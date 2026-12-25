import assert from "node:assert/strict"
import { once } from "node:events"
import test from "node:test"
import express from "express"
import { testDatabase } from "../helpers/testDatabase"

test("monthly summary, pages, categories and reports share one period", async (t) => {
  process.env.APP_TIMEZONE = "Asia/Kolkata"
  const { db, schema, cleanup } = await testDatabase(t)
  const { signAccessToken } = await import("../../src/utils/jwt")
  const { default: service } = await import("../../src/services/expenseService")
  const app = express()
  app.use("/expense", (await import("../../src/routes/expenseRouter")).default)
  const server = app.listen(0, "127.0.0.1")
  await once(server, "listening")
  cleanup.push(async () => {
    server.close()
    await once(server, "close")
  })
  const addr = server.address()
  assert.ok(addr && typeof addr !== "string")

  const [me, friend] = await db
    .insert(schema.users)
    .values(
      ["A", "B"].map((firstName) => ({
        firstName,
        lastName: "Test",
        email: firstName + "@example.invalid",
        passwordHash: "disabled",
      }))
    )
    .returning()
  const headers = { Authorization: "Bearer " + signAccessToken(me.id, 120) }
  const get = async (path: string, status = 200) => {
    const res = await fetch(`http://127.0.0.1:${addr.port}/expense${path}`, {
      headers,
    })
    assert.equal(res.status, status, path)
    return res
  }
  const data = async (path: string) => (await (await get(path)).json()).data
  const start = "2024-01-31T18:30:00Z"
  const end = "2024-02-29T18:30:00Z"
  await db.insert(schema.expenses).values([
    ...Array.from({ length: 103 }, (_, i) => ({
      userId: me.id,
      amount: "1.00",
      categoryId: 1,
      expenseDate: start,
      description: "Lunch " + i,
    })),
    {
      userId: me.id,
      amount: "3.00",
      categoryId: 2,
      expenseDate: "2024-02-29T18:29:59.999999Z",
    },
    { userId: me.id, amount: "4.00", categoryId: 1, expenseDate: end },
    {
      userId: me.id,
      amount: "5.00",
      categoryId: 1,
      expenseDate: "2024-01-31T18:29:59Z",
    },
    { userId: friend.id, amount: "10.00", categoryId: 1, expenseDate: start },
  ])
  const [split] = await db
    .insert(schema.splitExpenses)
    .values({
      createdBy: friend.id,
      paidBy: friend.id,
      description: "Cab",
      totalAmount: "20.00",
      category: 1,
      expenseDate: start,
    })
    .returning()
  await db
    .insert(schema.splitExpenseParticipants)
    .values({ userId: me.id, splitExpenseId: split.id, amountOwed: "10.00" })
  await db.insert(schema.userFinancialSummary).values([
    {
      userId: me.id,
      year: 2023,
      month: 12,
      budget: "200.00",
      totalIncome: "400.00",
    },
    {
      userId: me.id,
      year: 2024,
      month: 3,
      budget: "500.00",
      totalIncome: "900.00",
    },
  ])
  await db.insert(schema.categoryLimits).values([
    { userId: me.id, categoryId: 1, amount: "50.00", updatedAt: start },
    { userId: me.id, categoryId: 2, amount: "75.00", updatedAt: end },
  ])
  const period = "month=2&year=2024"
  const summary = await data("/summary?" + period)
  assert.equal(summary.isCurrentMonth, false)
  assert.equal((await data("/summary")).isCurrentMonth, true)
  assert.equal(summary.spent, 116)
  assert.equal(summary.personal, 106)
  assert.equal(summary.splitShare, 10)
  assert.equal(summary.left, 84)
  assert.equal(summary.income, 400)
  assert.equal(summary.recent.length, 5)
  assert.equal(summary.recent[0].categoryId, 2)
  const food = summary.byCategory.find((c: any) => c.categoryId === 1)
  assert.equal(food.limit, 50)
  assert.equal(food.lastMonth, 5)
  assert.equal(
    summary.byCategory.find((c: any) => c.categoryId === 2).limit,
    null
  )
  for (const [filter, count, total] of [
    ["", 105, summary.spent],
    ["&categoryId=1", 104, food.amount],
  ] as const) {
    const ids = new Set<string>()
    for (let page = 1; page <= 6; page++) {
      const res = await data(
        `?filter=month&${period}${filter}&page=${page}&limit=25`
      )
      assert.equal(res.count, count)
      assert.equal(Number(res.total), total)
      assert.equal(
        res.expenses.length,
        Math.min(25, Math.max(0, count - (page - 1) * 25))
      )
      for (const row of res.expenses) ids.add(row.id)
    }
    assert.equal(ids.size, count)
    assert.ok(ids.has(split.id))
  }
  assert.equal((await data("?filter=month&year=2024&month=3")).count, 1)
  assert.deepEqual((await data("/summary?year=2024&month=4")).recent, [])
  await get("?filter=month&month=13", 400)
  await get("/generate-report?filter=month&year=1999", 400)
  const list = t.mock.method(service, "list")
  const pdf = await get(
    "/generate-report?filter=month&" + period + "&source=split"
  )
  assert.equal(pdf.headers.get("content-type"), "application/pdf")
  assert.equal(
    Buffer.from(await pdf.arrayBuffer())
      .subarray(0, 4)
      .toString(),
    "%PDF"
  )
  const report = await list.mock.calls[0].result
  assert.ok(report)
  assert.deepEqual(
    report.expenses.map((x: any) => x.id),
    [split.id]
  )
})
