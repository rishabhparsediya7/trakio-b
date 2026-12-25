import assert from "node:assert/strict"
import test from "node:test"
import { once } from "node:events"
import express from "express"
import { sql } from "drizzle-orm"
import { createServer } from "node:http"
import { testDatabase } from "../helpers/testDatabase"

test("shared expense history, visibility boundaries and edit conflicts", async (t) => {
  const { db, schema, cleanup } = await testDatabase(t)
  const { initSocket, getIO } = await import("../../src/socket")
  const { signAccessToken } = await import("../../src/utils/jwt")
  const app = express()
  app.use(express.json())
  app.use("/api/split", (await import("../../src/routes/splitRouter")).default)
  const server = createServer(app)
  initSocket(server)
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const addr = server.address()
  assert.ok(addr && typeof addr !== "string")
  const request = async (
    user: string,
    path: string,
    status: number,
    method = "GET",
    body?: object
  ) => {
    const response = await fetch(
      `http://127.0.0.1:${addr.port}/api/split/${path}`,
      {
        method,
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + signAccessToken(user, 120),
        },
        body: JSON.stringify(body),
      }
    )
    const result = await response.json()
    assert.equal(response.status, status, JSON.stringify(result))
    return result.data
  }
  cleanup.push(() => getIO().close())
  const { default: splits } = await import("../../src/services/splitService")
  const { default: groups } = await import("../../src/services/groupService")
  const { default: activity } = await import("../../src/services/activityService")
  const { default: money } = await import("../../src/services/expenseService")
  const { getHistory, notifications } = await import(
    "../../src/services/expenseHistoryService"
  )
  const [a, b, c, d] = (
    await db
      .insert(schema.users)
      .values(
        ["Rishabh", "Rahul", "Aman", "Other"].map((firstName) => ({
          firstName,
          lastName: "Test",
          email: firstName + "@example.invalid",
          passwordHash: "disabled",
          budgetReminders: false,
        }))
      )
      .returning()
  ).map((u) => u.id)
  await db
    .insert(schema.friends)
    .values(
      [b, c].map((friendId) => ({ userId: a, friendId, status: "accepted" }))
    )
  const bill = {
    description: "Dinner",
    totalAmount: 1000,
    category: 1,
    paidBy: a,
    splitType: "equal" as const,
    participants: [a, b].map((userId) => ({ userId })),
  }
  const split = await splits.create(a, null, bill)
  const id = split.id
  assert.equal(split.version, 1)
  assert.equal(split.historyCount, 1)
  await assert.rejects(getHistory(id, d), { status: 404 })
  await assert.rejects(splits.update(id, b, { ...bill, version: 1 }), {
    status: 403,
  })
  const same = await splits.update(id, a, {
    ...bill,
    expenseDate: new Date(split.expenseDate).toISOString(),
    version: 1,
  })
  assert.equal(same.version, 1)
  assert.equal((await activity.getFeed(b, { limit: 25, offset: 0 })).length, 1)
  const revised = { ...bill, version: 1, totalAmount: 1200 }
  // Force an insert failure after the split and shares have been changed.
  await db.execute(
    sql`ALTER TABLE "expenseHistory" ADD CONSTRAINT reject_version CHECK (version <> 2)`
  )
  await assert.rejects(
    splits.update(id, a, revised),
    /expenseHistory|reject_version/
  )
  await db.execute(
    sql`ALTER TABLE "expenseHistory" DROP CONSTRAINT reject_version`
  )
  const unchanged = await splits.details(id, b)
  assert.equal(unchanged.totalAmount, 1000)
  assert.equal(
    unchanged.participants.find((p) => p.userId === b)?.amountOwed,
    500
  )
  assert.equal(unchanged.historyCount, 1)
  assert.equal((await activity.getFeed(b, { limit: 25, offset: 0 })).length, 1)
  const attempts = await Promise.allSettled([
    splits.update(id, a, revised),
    splits.update(id, a, revised),
  ])
  assert.equal(attempts.filter((r) => r.status === "fulfilled").length, 1)
  const conflict = attempts.find((r) => r.status === "rejected")
  assert.equal(conflict?.reason.status, 409)
  await assert.rejects(splits.remove(id, a, 1), { status: 409 })
  const edited = await getHistory(id, b)
  assert.equal(edited.totalVersions, 2)
  const change = edited.history[0].changes.find((x) => x.userId === b)
  assert.equal(change?.before, "₹500")
  assert.equal(change?.after, "₹600")
  const replacement = {
    ...bill,
    description: "Secret replacement",
    participants: [a, c].map((userId) => ({ userId })),
  }
  await splits.update(id, a, { ...replacement, version: 2 })
  const removed = await getHistory(id, b)
  assert.equal(removed.removed, true)
  assert.equal(removed.history[0].action, "removed")
  assert.equal(removed.expense.description, "Dinner")
  assert.doesNotMatch(JSON.stringify(removed), /Secret|Aman/)
  assert.equal((await getHistory(id, c)).totalVersions, 1)
  const visible = await activity.getFeed(b, { limit: 25, offset: 0 })
  assert.equal(visible[0].action, "expense_removed")
  assert.doesNotMatch(JSON.stringify(visible), /Secret|Aman/)
  await assert.rejects(splits.details(id, b), { status: 404 })
  await splits.update(id, a, {
    ...replacement,
    description: "Private edit",
    version: 3,
    category: 2,
    paidBy: c,
  })
  assert.deepEqual(await getHistory(id, b), removed)
  const payer = await getHistory(id, c)
  assert.ok(payer.history[0].changes.some((x) => x.field === "paidBy"))
  assert.ok(payer.history[0].changes.some((x) => x.field === "category"))
  await splits.remove(id, c, 4)
  const deleted = await getHistory(id, a)
  assert.ok(deleted.isDeleted)
  assert.equal(deleted.expense.description, "Private edit")
  assert.equal(deleted.history[0].performedBy?.id, c)
  assert.equal(deleted.expense.canEdit, false)
  assert.deepEqual(await getHistory(id, b), removed)
  assert.deepEqual(await activity.getFeed(b, { limit: 25, offset: 0 }), visible)
  const log = (await activity.getFeed(a, { limit: 25, offset: 0 }))[0]
  assert.equal(log.splitExpenseId, null)
  assert.equal(log.metadata.expenseId, id)
  assert.equal((await money.summary(a)).splitShare, 0)
  await assert.rejects(getHistory(id, d), { status: 404 })

  // A re-added participant can see both periods, but no edits from the gap.
  const again = await request(a, "create", 201, "POST", bill)
  await request(a, again.id, 409, "PUT", replacement)
  await request(a, again.id, 200, "PUT", { ...replacement, version: 1 })
  await request(a, again.id, 200, "PUT", {
    ...replacement,
    version: 2,
    description: "Private edit",
  })
  await request(b, "details/" + again.id, 404)
  await request(d, again.id + "/history", 404)
  const past = await request(b, again.id + "/history", 200)
  assert.equal(past.removed, true)
  assert.doesNotMatch(JSON.stringify(past), /Secret|Private|Aman/)
  await request(a, again.id, 200, "PUT", { ...bill, version: 3 })
  const readded = await request(b, again.id + "/history", 200)
  assert.deepEqual(
    readded.history.map((entry: { action: string }) => entry.action),
    ["joined", "removed", "created"]
  )
  assert.doesNotMatch(JSON.stringify(readded), /Secret|Private|Aman/)
  const payment = await splits.settle(b, { friendId: a, groupId: null })
  await request(a, again.id, 200, "PUT", { ...revised, version: 4 })
  await request(a, again.id + "?version=4", 409, "DELETE")
  await request(a, again.id + "?version=5", 200, "DELETE")
  assert.equal((await request(b, again.id + "/history", 200)).isDeleted, true)
  const [savedPayment] = await db.select().from(schema.settlements)
  assert.equal(savedPayment.batchId, payment.batchId)
  assert.equal(Number(savedPayment.amount), 500)

  const old = edited.expense
  const event = {
    expenseId: id,
    performedBy: a,
    action: "updated" as const,
    groupId: null,
    version: 3,
    snapshot: { ...old, description: "Rename", categoryId: 3 },
  }
  assert.deepEqual(notifications(event, "Rishabh", old), [])
  const pushes = notifications(
    { ...event, snapshot: { ...old, paidBy: b } },
    "Rishabh",
    old
  )
  assert.deepEqual(
    pushes.map((p) => p.id),
    [b]
  )
  assert.match(pushes[0].body, /now the payer/)
  const removal = notifications(
    {
      ...event,
      snapshot: {
        ...old,
        description: "Secret",
        participants: old.participants.filter((p) => p.userId !== b),
      },
    },
    "Rishabh",
    old
  )
  assert.equal(removal[0].title, "Dinner")
  assert.match(removal[0].body, /removed/)

  const group = await groups.create(a, { name: "Trip", members: [b, c] })
  const groupBill = await splits.create(a, group.id, bill)
  const removedLater = await splits.create(a, group.id, bill)
  await groups.removeMembers(group.id, [c], c)
  await splits.update(removedLater.id, a, {
    ...revised,
    description: "Hidden dinner",
  })
  await splits.update(groupBill.id, a, {
    ...revised,
    description: "While away",
  })
  assert.equal((await getHistory(groupBill.id, c)).totalVersions, 1)
  await groups.addMembers(group.id, [c], a)
  await splits.remove(removedLater.id, a, 2)
  const visibleDelete = await getHistory(removedLater.id, c)
  assert.equal(visibleDelete.isDeleted, true)
  assert.equal(visibleDelete.expense.description, "Dinner")
  assert.doesNotMatch(JSON.stringify(visibleDelete), /Hidden dinner/)
  assert.equal(
    (await getHistory(removedLater.id, b)).expense.description,
    "Hidden dinner"
  )
  const { default: chat } = await import("../../src/services/groupChatService")
  assert.doesNotMatch(
    JSON.stringify(await chat.getMessages(group.id, c, 25, 0)),
    /Hidden dinner/
  )
  assert.doesNotMatch(
    JSON.stringify(
      await activity.getFeed(c, { groupId: group.id, limit: 25, offset: 0 })
    ),
    /Hidden dinner/
  )
  await splits.update(groupBill.id, a, {
    ...bill,
    version: 2,
    description: "Returned",
  })
  const back = await getHistory(groupBill.id, c)
  assert.doesNotMatch(JSON.stringify(back), /While away/)
  assert.equal(back.totalVersions, 2)
  await groups.removeMembers(group.id, [c], c)
  await groups.deleteForMe(group.id, c)
  await assert.rejects(getHistory(groupBill.id, c), { status: 404 })
  assert.equal(
    (await splits.details(groupBill.id, c).catch((e) => e)).status,
    404
  )
})
