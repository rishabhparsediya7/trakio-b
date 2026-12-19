// Run from backend with node --import tsx --test scripts/group-history.test.ts.
// Uses the local Docker credentials, never an existing app database.
import "dotenv/config"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { once } from "node:events"
import test from "node:test"
import express from "express"
import pg from "pg"
import { migrate } from "drizzle-orm/node-postgres/migrator"

test("leave, read history, hide for me, rejoin and leave the last group", async (t) => {
  const name = "trakio_test_" + randomUUID().replace(/-/g, "")
  const admin = new pg.Client({
    host: "127.0.0.1",
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: "postgres",
    ssl: false,
  })
  await admin.connect()
  await admin.query(`CREATE DATABASE "${name}"`)
  const cleanup: (() => Promise<unknown>)[] = []
  t.after(async () => {
    for (const close of cleanup.reverse()) await close()
    await admin.query(`DROP DATABASE "${name}"`)
    await admin.end()
  })
  Object.assign(process.env, {
    DB_HOST: "127.0.0.1",
    DB_SSL: "false",
    DB_NAME: name,
    JWT_SECRET: randomUUID(),
    CATEGORY_MODEL: "off",
  })
  const { db, schema } = await import("../src/db")
  cleanup.push(() => db.$client.end())
  await migrate(db, { migrationsFolder: "src/db/migrations" })
  const { initSocket, getIO } = await import("../src/socket")
  const { signAccessToken } = await import("../src/utils/jwt")
  const { default: money } = await import("../src/services/expenseService")
  const { default: chat } = await import("../src/services/groupChatService")
  const app = express()
  app.use(express.json())
  app.use("/group", (await import("../src/routes/groupRouter")).default)
  app.use("/split", (await import("../src/routes/splitRouter")).default)
  app.use("/activity", (await import("../src/routes/activityRouter")).default)
  const server = createServer(app)
  initSocket(server)
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const addr = server.address()
  assert.ok(addr && typeof addr !== "string")
  cleanup.push(() => getIO().close())
  const request = async (
    id: string,
    path: string,
    body?: object,
    status = 200,
    method = body ? "POST" : "GET"
  ) => {
    const response = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + signAccessToken(id, 120),
      },
      body: JSON.stringify(body),
    })
    const text = await response.text()
    assert.equal(response.status, status, `${method} ${path} ${text}`)
    return path.endsWith("/export") ? text : JSON.parse(text).data
  }
  const [a, b, c, d] = (
    await db
      .insert(schema.users)
      .values(
        ["A", "B", "C", "D"].map((firstName) => ({
          firstName,
          lastName: "Test",
          email: firstName + "@example.invalid",
          passwordHash: "disabled",
          isPremium: true,
        }))
      )
      .returning()
  ).map((u) => u.id)
  const { id: groupId } = await request(a, "/group/create", {
    name: "Trip",
    members: [b, c],
  })
  const detail = "/group/details/" + groupId
  const entries = "/split/entries?groupId=" + groupId
  const messages = "/group/" + groupId + "/messages"
  const csv = "/group/" + groupId + "/export"
  const leave = (id: string, status = 200) =>
    request(id, "/group/removeMembers", { groupId, members: [id] }, status)
  const hide = (id: string, status = 200) =>
    request(id, "/group/deleteForMe", { groupId }, status)
  const bill = {
    groupId,
    description: "Dinner",
    splitType: "equal",
    totalAmount: 200,
    category: 1,
    paidBy: a,
    participants: [a, b].map((userId) => ({ userId })),
  }
  const split = await request(a, "/split/create", bill, 201)
  await chat.sendText(groupId, b, "Before leaving")
  await hide(a, 403)
  await leave(a, 400)
  await request(d, detail, undefined, 403)
  const payment = await request(
    b,
    "/split/settle",
    { groupId, friendId: a },
    201
  )
  await leave(a)
  assert.ok((await request(a, "/group/list"))[0].leftAt)
  assert.notEqual((await request(b, detail)).createdByUser, a)
  await request(a, "/group/update", { groupId, name: "Fail" }, 403)
  await request(a, "/group/addMembers", { groupId, members: [d] }, 403)
  await request(a, "/split/create", bill, 403)
  await request(b, "/split/create", bill, 403)
  await request(a, "/split/" + split.id, bill, 403, "PUT")
  await request(a, "/split/" + split.id, undefined, 403, "DELETE")
  await request(b, "/split/settle/" + payment.batchId, undefined, 403, "DELETE")
  await assert.rejects(chat.sendText(groupId, a, "Blocked"), { status: 403 })
  await request(b, "/group/update", { groupId, name: "New name" })
  await chat.sendText(groupId, b, "Private")
  const later = await request(
    b,
    "/split/create",
    {
      ...bill,
      description: "Private",
      paidBy: b,
      expenseDate: "2020-01-01T00:00:00Z",
      participants: [b, c].map((userId) => ({ userId })),
    },
    201
  )
  const checkHistory = async () => {
    const history = await request(a, detail)
    assert.equal(history.totals.spent, 200)
    const rows = (await request(a, entries)).entries
    assert.equal(rows.length, 2)
    assert.equal(rows.find((r: any) => r.kind === "payment").canUndo, false)
    assert.equal(
      (await request(a, "/split/details/" + split.id)).canEdit,
      false
    )
    await request(a, "/split/details/" + later.id, undefined, 404)
    assert.doesNotMatch(await request(a, csv), /Private/)
    const texts = JSON.stringify(await request(a, messages))
    assert.match(texts, /Before leaving/)
    assert.doesNotMatch(texts, /Private/)
    assert.doesNotMatch(
      JSON.stringify(await request(a, "/activity")),
      /Private/
    )
  }
  await checkHistory()
  assert.equal((await request(a, detail)).name, "Trip")
  assert.equal(
    (await request(a, "/split/details/" + split.id)).groupName,
    "Trip"
  )
  assert.equal((await money.summary(a)).recent[0].groupName, "Trip")
  assert.equal((await request(b, "/group/list"))[0].lastEntry.groupId, groupId)
  await hide(a)
  assert.deepEqual(await request(a, "/group/list"), [])
  for (const path of [detail, entries, messages, csv])
    await request(a, path, undefined, 403)
  assert.equal((await money.summary(a)).splitShare, 100)
  assert.equal((await request(b, detail)).totals.spent, 400)
  await request(b, "/group/addMembers", { groupId, members: [a] })
  await request(b, "/split/" + later.id, { ...bill, paidBy: b }, 403, "PUT")
  await checkHistory()
  assert.equal((await request(a, "/group/list"))[0].leftAt, null)
  await chat.sendText(groupId, a, "Back again")
  assert.match(JSON.stringify(await request(a, messages)), /Back again/)
  await hide(a, 403)
  await leave(a)
  await request(c, "/split/settle", { groupId, friendId: b }, 201)
  await leave(b)
  await leave(c)
  assert.ok((await request(c, detail)).leftAt)
  await hide(c)
  assert.ok((await request(b, detail)).leftAt)
  assert.equal((await money.summary(a)).splitShare, 100)

  // B owes A, C owes B. B's net is zero. B can leave, and switching
  // simplification off must still leave only C owing A.
  const chain = await request(a, "/group/create", {
    name: "Chain",
    members: [b, c],
  })
  for (const [payer, debtor] of [
    [a, b],
    [b, c],
  ]) {
    await request(
      payer,
      "/split/create",
      {
        ...bill,
        groupId: chain.id,
        paidBy: payer,
        participants: [{ userId: debtor }],
      },
      201
    )
  }
  await request(b, "/group/removeMembers", { groupId: chain.id, members: [b] })
  await request(a, "/group/update", { groupId: chain.id, simplifyDebts: false })
  const chainDebts = (await request(a, "/group/details/" + chain.id)).debts
  assert.deepEqual(
    chainDebts.map((d: any) => [d.from, d.to, d.amount]),
    [[c, a, 200]]
  )
  await request(a, "/split/settle", { groupId: chain.id, friendId: b }, 400)
  await request(c, "/split/settle", { groupId: chain.id, friendId: a }, 201)
  assert.deepEqual((await request(a, "/group/details/" + chain.id)).debts, [])
})
