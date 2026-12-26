import assert from "node:assert/strict"
import test from "node:test"
import { createServer } from "node:http"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { eq } from "drizzle-orm"
import { once } from "node:events"
import express from "express"
import { testDatabase } from "../helpers/testDatabase"

test("direct friendship rules, provisional invitations and independent consent", async (t) => {
  const { db, schema, cleanup } = await testDatabase(t)
  const { initSocket, getIO } = await import("../../src/socket")
  const { signAccessToken, signSignupToken } = await import("../../src/utils/jwt")
  const app = express()
  app.use(express.json())
  app.use("/friends", (await import("../../src/routes/friendRouter")).default)
  const server = createServer(app)
  initSocket(server)
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  assert.ok(address && typeof address !== "string")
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
    const data = await res.json()
    assert.equal(res.status, status, JSON.stringify(data))
    return data.data
  }
  cleanup.push(() => getIO().close())
  const { default: splits } = await import("../../src/services/splitService")
  const { default: friends } = await import("../../src/services/friendService")
  const { default: groups } = await import("../../src/services/groupService")
  const { default: money } = await import("../../src/services/expenseService")
  const { default: activity } = await import("../../src/services/activityService")
  const { getHistory } = await import("../../src/services/expenseHistoryService")
  const { getPositions, sumParts } = await import(
    "../../src/services/balanceService"
  )
  const { default: auth } = await import("../../src/services/authService")
  const [a, b, c, d, e] = (
    await db
      .insert(schema.users)
      .values(
        ["Rishabh", "Rahul", "Aman", "Invited", "OtpContact"].map(
          (firstName, i) => ({
            firstName,
            lastName: "Test",
            email: firstName.toLowerCase() + "@example.invalid",
            passwordHash: "disabled",
            isEmailVerified: i < 3,
            isPlaceholder: i >= 3,
            budgetReminders: false,
          })
        )
      )
      .returning()
  ).map((x) => x.id)
  const bill = (paidBy: string, ids: string[], totalAmount = 1000) => ({
    paidBy,
    participants: ids.map((userId) => ({ userId })),
    totalAmount,
    description: "Dinner",
    category: 1,
    splitType: "equal" as const,
  })
  const direct = async (actor: string, paidBy: string, ids: string[]) =>
    splits.create(actor, null, bill(paidBy, ids))
  const position = async (viewer: string, other: string) =>
    sumParts((await getPositions(viewer)).get(other)) / 100
  const entryFilter = { limit: 25, offset: 0 }
  await assert.rejects(direct(a, a, [a, b]), { status: 403 })
  assert.equal(await friends.request(a, b), "sent")
  await assert.rejects(direct(a, a, [a, b]), { status: 403 })
  await friends.respond(b, a, "accept")
  const accepted = await direct(a, a, [a, b])
  assert.equal(await position(b, a), -500)
  await db
    .insert(schema.friends)
    .values({ userId: a, friendId: c, status: "accepted" })
  const multi = await splits.create(a, null, bill(a, [a, b, c], 3000))
  assert.equal(await position(b, a), -1500)
  assert.equal(
    (await friends.list(b)).people.some((p) => p.friendId === c),
    false
  )
  await splits.remove(multi.id, a, 1)
  await assert.rejects(direct(a, b, [a, b, c]), { status: 403 })
  await assert.rejects(
    splits.update(accepted.id, a, { ...bill(b, [a, b, c]), version: 1 }),
    { status: 403 }
  )

  const group = await groups.create(a, { name: "Goa", members: [b, c] })
  await splits.create(b, group.id, bill(b, [b, c]))
  const groupMember = (await friends.list(b)).people.find(
    (p) => p.friendId === c
  )
  assert.equal(groupMember?.isFriend, false)
  assert.equal(groupMember?.balance, 500)
  await assert.rejects(direct(b, b, [b, c]), { status: 403 })
  const [legacy] = await db
    .insert(schema.splitExpenses)
    .values({
      createdBy: b,
      paidBy: b,
      description: "Legacy",
      totalAmount: "200",
      category: 1,
      splitType: "equal",
    })
    .returning()
  await db.insert(schema.splitExpenseParticipants).values(
    [b, c].map((userId) => ({
      splitExpenseId: legacy.id,
      userId,
      amountOwed: "100",
    }))
  )
  await assert.rejects(
    splits.update(legacy.id, b, { ...bill(b, [b, c], 300), version: 1 }),
    { status: 403 }
  )
  await splits.update(legacy.id, b, { ...bill(b, [b, c], 100), version: 1 })
  await splits.settle(c, { friendId: b, groupId: null })
  await splits.remove(legacy.id, b, 2)
  // Keep the real settlement as a credit, then undo it to isolate the group test.
  const [legacyPayment] = await db.select().from(schema.settlements)
  await splits.undoSettle(legacyPayment.batchId, c)
  await splits.settle(c, { friendId: b, groupId: group.id })
  assert.equal(
    (await friends.list(b)).people.some((p) => p.friendId === c),
    false
  )

  // Each inviter retains their own provisional records. No implicit friendship.
  await assert.rejects(direct(a, a, [a, d]), { status: 403 })
  await db.insert(schema.friends).values([
    { userId: a, friendId: d, status: "pending" },
    { userId: b, friendId: d, status: "pending" },
  ])
  const first = await direct(a, a, [a, d])
  const second = await direct(b, b, [b, d])
  assert.equal(await position(a, d), 500)
  assert.equal(await position(d, a), 0)
  const payment = await splits.settle(a, {
    friendId: d,
    groupId: null,
    amount: 100,
  })
  assert.equal(await position(a, d), 400)
  const signed = await auth.findOrCreate(
    "invited@example.invalid",
    "Invited",
    "Test",
    ""
  )
  assert.equal(signed.success, true)
  assert.ok("userId" in signed)
  assert.equal(signed.userId, d)
  assert.equal(await position(d, a), 0)
  assert.equal((await money.summary(d)).splitShare, 0)
  assert.deepEqual(await splits.listEntries({ userId: d, ...entryFilter }), [])
  assert.deepEqual(await activity.getFeed(d, entryFilter), [])
  await assert.rejects(splits.details(first.id, d), { status: 404 })
  await assert.rejects(getHistory(second.id, d), { status: 404 })
  await assert.rejects(splits.undoSettle(payment.batchId, d), { status: 404 })
  const mixedGroup = await groups.create(a, {
    name: "Pending group",
    members: [d],
  })
  await splits.create(a, mixedGroup.id, bill(a, [a, d], 100))
  const mixed = await splits.settle(a, { friendId: d })
  assert.equal(mixed.payments.length, 2)
  await splits.undoSettle(mixed.batchId, d)
  assert.equal(await position(d, a), -50)
  await splits.undoSettle(mixed.batchId, a)
  await splits.settle(d, { friendId: a, groupId: mixedGroup.id })
  assert.equal(await position(d, a), 0)
  await assert.rejects(direct(a, a, [a, d]), { status: 403 })
  await assert.rejects(
    splits.update(first.id, a, { ...bill(a, [a, d], 1200), version: 1 }),
    { status: 403 }
  )
  await assert.rejects(friends.respond(d, a, "accept"), { status: 409 })
  let incoming = (await friends.requests(d)).received
  const review = incoming.find((p) => p.friendId === a)?.review
  assert.equal(review?.balance, -400)
  assert.equal(review?.entries.filter((e) => e.active).length, 2)
  await splits.update(first.id, a, { ...bill(a, [a, d], 800), version: 1 })
  await assert.rejects(friends.respond(d, a, "accept", review?.token), {
    status: 409,
  })
  incoming = (await friends.requests(d)).received
  const fresh = incoming.find((p) => p.friendId === a)!.review!
  assert.equal(fresh.balance, -300)
  const apiReview = (await request(d, "requests", 200)).received.find(
    (p: { friendId: string }) => p.friendId === a
  ).review
  assert.equal(apiReview.token, fresh.token)
  await request(d, "respond", 409, { friendId: a, action: "accept" })
  await request(d, "respond", 200, {
    friendId: a,
    action: "accept",
    reviewToken: apiReview.token,
  })
  assert.equal(await position(d, a), -300)
  assert.equal(await position(a, d), 300)
  assert.equal((await money.summary(d)).splitShare, 450)
  assert.equal((await getHistory(first.id, d)).totalVersions, 2)
  assert.equal(await position(d, b), 0)
  await friends.respond(d, b, "reject")
  assert.equal(await position(d, b), 0)
  assert.equal(await position(b, d), 0)
  assert.equal(
    (await splits.details(second.id, b)).provisionalContacts[0].status,
    "declined"
  )
  await assert.rejects(getHistory(second.id, d), { status: 404 })
  await direct(a, a, [a, d])
  // Re-friending after decline does not silently reactivate declined records.
  await db
    .insert(schema.friends)
    .values({ userId: b, friendId: d, status: "pending" })
  await friends.respond(d, b, "accept")
  assert.equal(await position(d, b), 0)
  await direct(b, b, [b, d])
  assert.equal(await position(d, b), -500)
  assert.equal(await position(b, d), 500)
  await assert.rejects(getHistory(second.id, d), { status: 404 })
  await db
    .insert(schema.friends)
    .values({ userId: a, friendId: e, status: "pending" })
  const paidByContact = await direct(a, e, [a, e])
  await db.insert(schema.otpTransactions).values({
    email: "otpcontact@example.invalid",
    otp: "123456",
    context: "signup",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  })
  const verified = await auth.verifyOTP(
    "otpcontact@example.invalid",
    "123456",
    signSignupToken({
      email: "otpcontact@example.invalid",
      firstName: "OTP",
      lastName: "Contact",
      passwordHash: "disabled",
    })
  )
  assert.ok(verified.success && "userId" in verified)
  assert.equal(verified.userId, e)
  assert.equal(await position(e, a), 0)
  await assert.rejects(splits.details(paidByContact.id, e), { status: 404 })
  const otpReview = (await friends.requests(e)).received[0].review!
  assert.equal(otpReview.balance, 500)
  await friends.respond(e, a, "accept", otpReview.token)
  assert.equal(await position(e, a), 500)
  assert.equal(await position(a, e), -500)

  // Local demo seeding must create reviewable placeholder entries too.
  const run = promisify(execFile)
  await run(process.execPath, [
    "--import",
    "tsx",
    "scripts/seed-demo.ts",
    "--email",
    "rishabh@example.invalid",
  ])
  const [demo] = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(eq(schema.users.email, "farah@demo.trakio.test"))
  assert.ok(demo)
  const demoReview = (await friends.requests(demo.id)).received.find(
    (r) => r.friendId === a
  )?.review
  assert.ok(demoReview?.entries.length)
  await run(process.execPath, [
    "--import",
    "tsx",
    "scripts/seed-demo.ts",
    "--reset",
  ])
  assert.equal(
    (
      await db
        .select()
        .from(schema.provisionalEntries)
        .where(eq(schema.provisionalEntries.inviteeId, demo.id))
    ).length,
    0
  )
})
