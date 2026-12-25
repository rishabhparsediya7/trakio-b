import assert from "node:assert/strict"
import test from "node:test"
import { createServer } from "node:http"
import { once } from "node:events"
import express from "express"
import { eq } from "drizzle-orm"
import { testDatabase } from "../helpers/testDatabase"

test("settled and group-free relationships, blocks, historical corrections and races", async (t) => {
  const { db, schema, cleanup } = await testDatabase(t)
  const { initSocket, getIO } = await import("../../src/socket")
  const { signAccessToken } = await import("../../src/utils/jwt")
  const app = express()
  app.use(express.json())
  app.use("/friends", (await import("../../src/routes/friendRouter")).default)
  const server = createServer(app)
  initSocket(server)
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  cleanup.push(() => getIO().close())
  const request = async (
    user: string,
    path: string,
    status: number,
    body?: object
  ) => {
    const res = await fetch(
      `http://127.0.0.1:${address.port}/friends/${path}`,
      {
        method: body ? "POST" : "GET",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + signAccessToken(user, 120),
        },
        body: JSON.stringify(body),
      }
    )
    const result = await res.json()
    assert.equal(res.status, status, JSON.stringify(result))
    return result.data
  }
  // Native WebSocket speaks the Engine.IO/WebSocket transport used by the app.
  // Wait for the namespace handshake and each Socket.IO acknowledgement.
  const connect = async (user: string) => {
    const ws = new WebSocket(
      `ws://127.0.0.1:${address.port}/socket.io/?EIO=4&transport=websocket`
    )
    cleanup.push(async () => {
      ws.close()
    })
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Socket connection timed out")),
        3000
      )
      ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer)
          reject(new Error("Socket connection failed"))
        },
        { once: true }
      )
      ws.addEventListener("message", (ev) => {
        const msg = String(ev.data)
        if (msg.startsWith("0"))
          ws.send("40" + JSON.stringify({ token: signAccessToken(user, 120) }))
        else if (msg === "2") ws.send("3")
        else if (msg.startsWith("40")) {
          clearTimeout(timer)
          resolve()
        }
      })
    })
    let sequence = 0
    return async (to: string) => {
      const prefix = "43" + ++sequence
      return new Promise<{ ok: boolean }>((resolve, reject) => {
        const timer = setTimeout(() => {
          ws.removeEventListener("message", receive)
          reject(new Error("Message acknowledgement timed out"))
        }, 3000)
        const receive = (ev: MessageEvent) => {
          const msg = String(ev.data)
          if (!msg.startsWith(prefix + "[")) return
          clearTimeout(timer)
          ws.removeEventListener("message", receive)
          resolve(JSON.parse(msg.slice(prefix.length))[0])
        }
        ws.addEventListener("message", receive)
        ws.send(
          "42" +
            sequence +
            JSON.stringify([
              "send-message",
              { receiverId: to, message: "ciphertext", nonce: "test-nonce" },
            ])
        )
      })
    }
  }
  const { default: friends } = await import("../../src/services/friendService")
  const { default: groups } = await import("../../src/services/groupService")
  const { default: splits } = await import("../../src/services/splitService")
  const { default: people } = await import("../../src/services/usersService")
  const { getRelations } = await import("../../src/services/peopleService")
  const { getHistory } = await import("../../src/services/expenseHistoryService")
  const { default: activity } = await import("../../src/services/activityService")
  const { getPositions, sumParts } = await import(
    "../../src/services/balanceService"
  )
  const [a, b, c, d, e, f] = (
    await db
      .insert(schema.users)
      .values(
        ["Rishabh", "Rahul", "Aman", "D", "E", "F"].map((firstName) => ({
          firstName,
          lastName: "Test",
          email: firstName.toLowerCase() + "@example.invalid",
          passwordHash: "disabled",
          isEmailVerified: true,
          budgetReminders: false,
        }))
      )
      .returning()
  ).map((x) => x.id)
  const bond = async (x: string, y: string) => {
    await db
      .insert(schema.friends)
      .values({ userId: x, friendId: y, status: "accepted" })
  }
  await bond(a, b)
  await bond(a, c)
  await bond(b, c)
  await db.insert(schema.userKeys).values({
    userId: a,
    publicKey: "test-key",
    encryptedPrivateKey: "test-key",
  })
  const send = await connect(a)
  assert.equal((await send(b)).ok, true)
  const bill = (paidBy: string, ids: string[], totalAmount = 1000) => ({
    description: "Dinner",
    paidBy,
    participants: ids.map((userId) => ({ userId })),
    totalAmount,
    category: 1,
    splitType: "equal" as const,
  })
  const position = async (x: string, y: string) =>
    sumParts((await getPositions(x)).get(y)) / 100
  const group = (name: string, members: string[]) =>
    groups.create(a, { name, members, simplifyDebts: false })

  // First settle an independent direct expense, to verify later payment undo.
  const earlier = await splits.create(a, null, bill(a, [a, b]))
  for (const [actor, other] of [
    [a, b],
    [b, a],
  ]) {
    const state = await request(actor, other + "/relationship", 200)
    assert.equal(state.hasOutstandingBalance, true)
    assert.equal(state.groups.length, 0)
    await request(actor, "unfriend", 409, { friendId: other })
    await request(actor, "block", 409, { friendId: other })
  }
  const priorPayment = await splits.settle(b, { friendId: a, groupId: null })
  const goa = await group("Goa Trip", [b, c])
  const office = await group("Office Expenses", [b])
  const hotel = await splits.create(a, goa.id, bill(a, [a, b, c], 3000))
  const lunch = await splits.create(b, null, bill(b, [a, b], 400))
  assert.equal(await position(a, b), 800)
  const initial = await friends.relationship(a, b)
  assert.equal(initial.balance, 800)
  assert.equal(initial.groups.length, 2)
  assert.equal(initial.canBlock, false)
  assert.equal(initial.canUnfriend, false)
  await assert.rejects(friends.block(b, a), { status: 409 })
  await splits.settle(b, { friendId: a })
  assert.equal(await position(a, b), 0)
  assert.equal(await position(a, c), 1000)
  await assert.rejects(friends.unfriend(a, b), { status: 409 })
  await assert.rejects(friends.block(b, a), { status: 409 })
  await assert.rejects(groups.removeMembers(goa.id, [a], a), { status: 400 })
  await groups.removeMembers(goa.id, [b], b)
  assert.equal((await friends.relationship(a, b)).groups.length, 1)
  await assert.rejects(friends.unfriend(a, b), { status: 409 })
  await groups.removeMembers(office.id, [b], b)
  assert.equal((await friends.relationship(a, b)).canUnfriend, true)
  assert.equal((await groups.details(goa.id, b)).leftAt !== null, true)
  await request(a, "unfriend", 200, { friendId: b })
  assert.equal((await getRelations(a)).has(b), false)
  assert.equal((await getRelations(b)).has(a), false)
  assert.equal((await send(b)).ok, false)
  assert.equal(
    (await friends.list(a)).people.some((p) => p.friendId === b),
    false
  )
  assert.equal(
    (await friends.list(b)).people.some((p) => p.friendId === a),
    false
  )
  assert.equal(await position(a, c), 1000)
  assert.equal((await getHistory(hotel.id, b)).totalVersions, 1)
  assert.equal((await getHistory(lunch.id, a)).totalVersions, 1)
  await assert.rejects(splits.create(a, null, bill(a, [a, b])), { status: 403 })
  await assert.rejects(splits.create(c, null, bill(c, [a, b, c], 3000)), {
    status: 403,
  })
  // A real payment stays recorded, and a decrease/delete/undo cannot reopen
  // debt after the participants deliberately ended their relationship.
  await assert.rejects(splits.remove(earlier.id, a, 1), { status: 409 })
  await assert.rejects(
    splits.update(earlier.id, a, { ...bill(a, [a, b], 800), version: 1 }),
    { status: 409 }
  )
  await assert.rejects(splits.undoSettle(priorPayment.batchId, b), {
    status: 409,
  })
  assert.equal((await getHistory(earlier.id, a)).totalVersions, 1)
  assert.equal(await position(a, b), 0)
  await splits.update(earlier.id, a, {
    ...bill(a, [a, b]),
    description: "Correct title",
    version: 1,
  })
  assert.equal((await getHistory(earlier.id, b)).totalVersions, 2)
  await assert.rejects(groups.addMembers(goa.id, [b], a), { status: 409 })
  await assert.rejects(
    groups.create(c, { name: "No bypass", members: [a, b] }),
    { status: 409 }
  )
  assert.equal(await friends.request(b, a), "sent")
  await assert.rejects(
    groups.create(c, { name: "Still pending", members: [a, b] }),
    { status: 409 }
  )
  await friends.respond(a, b, "accept")
  const joinedAgain = await group("New group", [b])
  await groups.removeMembers(joinedAgain.id, [b], b)

  await request(a, "block", 200, { friendId: b })
  const blocked = await request(a, "blocked", 200)
  assert.deepEqual(
    blocked.map((p: { id: string }) => p.id),
    [b]
  )
  assert.deepEqual(await request(b, "blocked", 200), [])
  assert.equal((await friends.relationship(a, b)).blockedByMe, true)
  assert.equal((await friends.relationship(b, a)).blockedByMe, false)
  assert.equal((await friends.relationship(b, a)).available, false)
  assert.equal((await getRelations(a)).has(b), false)
  await request(b, "request", 404, { friendId: a })
  await request(a, "request", 404, { friendId: b })
  assert.deepEqual(await people.search("rahul@example.invalid", a), [])
  assert.deepEqual(await people.search("rishabh@example.invalid", b), [])
  await assert.rejects(
    people.resolveContact(a, { email: "rahul@example.invalid" }),
    { status: 404 }
  )
  await assert.rejects(
    friends.invite(b, { email: "rishabh@example.invalid" }),
    { status: 404 }
  )
  assert.equal(
    (await friends.suggestions(a)).some((p) => p.id === b),
    false
  )
  await assert.rejects(splits.remind(a, b), { status: 404 })
  assert.equal((await send(b)).ok, false)
  assert.equal(
    (
      await db
        .select()
        .from(schema.messages)
        .where(eq(schema.messages.senderId, a))
    ).length,
    1
  )
  await assert.rejects(splits.create(c, null, bill(c, [a, b, c], 3000)), {
    status: 403,
  })
  await assert.rejects(groups.addMembers(goa.id, [b], a), { status: 409 })
  await assert.rejects(
    groups.create(c, { name: "Blocked roster", members: [a, b] }),
    { status: 409 }
  )
  assert.equal(
    (await getHistory(earlier.id, b)).expense.description,
    "Correct title"
  )
  assert.ok((await activity.getFeed(b, { limit: 25, offset: 0 })).length > 0)
  assert.equal(await position(a, c), 1000)

  // Mutual blocks are independent and only the blocker can remove theirs.
  await friends.block(b, a)
  await request(a, "unblock", 200, { friendId: b })
  assert.deepEqual(await friends.blocked(a), [])
  assert.equal((await friends.relationship(a, b)).available, false)
  await assert.rejects(friends.request(a, b), { status: 404 })
  await friends.unblock(b, a)
  assert.equal((await friends.relationship(a, b)).available, true)
  assert.equal((await friends.relationship(a, b)).isFriend, false)
  await assert.rejects(
    groups.create(c, { name: "Unblocked, not reconnected", members: [a, b] }),
    { status: 409 }
  )
  await friends.request(a, b)
  await friends.respond(b, a, "accept")
  assert.equal((await friends.relationship(a, b)).isFriend, true)
  await splits.create(a, null, bill(a, [a, b]))
  assert.equal(await position(a, b), 500)

  // An overall zero can still contain offsetting group and direct balances.
  // Clear those parts before leaving the group, without a real cash transfer.
  await bond(d, e)
  const offsets = await groups.create(d, {
    name: "Offsetting balances",
    members: [e],
    simplifyDebts: false,
  })
  await splits.create(d, offsets.id, bill(d, [d, e], 400))
  await splits.create(e, null, bill(e, [d, e], 400))
  const even = await friends.relationship(d, e)
  assert.equal(even.balance, 0)
  assert.equal(even.hasOutstandingBalance, false)
  assert.equal(even.canBlock, false)
  await assert.rejects(groups.removeMembers(offsets.id, [e], e), {
    status: 400,
  })
  const cleared = await splits.settle(d, { friendId: e })
  assert.equal(cleared.payments.length, 2)
  assert.equal((await getPositions(d)).has(e), false)
  await groups.removeMembers(offsets.id, [e], e)
  await friends.unfriend(d, e)

  // A pending request without debt is cancelled by a block.
  await friends.request(d, e)
  await friends.block(e, d)
  assert.equal((await friends.requests(e)).received.length, 0)
  assert.equal((await friends.requests(d)).sent.length, 0)
  await assert.rejects(friends.respond(e, d, "accept"), { status: 404 })

  // The ledger lock also serializes a block against new group membership.
  const attempts = await Promise.allSettled([
    friends.block(c, f),
    groups.create(d, { name: "Race", members: [c, f] }),
  ])
  assert.equal(attempts.filter((x) => x.status === "fulfilled").length, 1)
  const race = await friends.relationship(c, f)
  assert.ok(
    (race.blockedByMe && race.groups.length === 0) ||
      (!race.blockedByMe && race.groups.length === 1)
  )
  await bond(e, f)
  const directRace = await Promise.allSettled([
    friends.block(e, f),
    splits.create(f, null, bill(f, [e, f])),
  ])
  assert.equal(directRace.filter((x) => x.status === "fulfilled").length, 1)
  const after = await friends.relationship(e, f)
  assert.ok(
    (after.blockedByMe && !after.hasOutstandingBalance) ||
      (!after.blockedByMe && after.hasOutstandingBalance)
  )

  const [placeholder] = await db
    .insert(schema.users)
    .values({
      firstName: "Invitee",
      lastName: "Test",
      email: "invitee@example.invalid",
      passwordHash: "disabled",
      isPlaceholder: true,
      budgetReminders: false,
    })
    .returning()
  await db
    .insert(schema.friends)
    .values({ userId: a, friendId: placeholder.id, status: "pending" })
  await splits.create(a, null, bill(a, [a, placeholder.id]))
  const { default: auth } = await import("../../src/services/authService")
  assert.equal(
    (await auth.findOrCreate(placeholder.email, "Invitee", "Test", "")).success,
    true
  )
  const pending = await friends.relationship(placeholder.id, a)
  assert.equal(pending.balance, 0)
  assert.equal(pending.hasOutstandingBalance, true)
  await assert.rejects(friends.block(placeholder.id, a), { status: 409 })
  await friends.respond(placeholder.id, a, "reject")
  await friends.block(placeholder.id, a)
  assert.equal(await position(a, placeholder.id), 0)
})
