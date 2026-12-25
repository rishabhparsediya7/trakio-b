import assert from "node:assert/strict"
import test from "node:test"
import { testExpenseApi } from "../helpers/testExpenseApi"

test("expense options, quick-add drafts and filters use the saved category and payment method", async (t) => {
  process.env.APP_TIMEZONE = "Asia/Kolkata"
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-05-18T12:00:00Z"),
  })
  const fixture = await testExpenseApi(t)
  const me = await fixture.createUser("Neha")
  const { categories, paymentMethods } = await me.data<{
    categories: { id: number; name: string }[]
    paymentMethods: { id: number; name: string }[]
  }>("GET", "/options")
  const food = categories.find(({ name }) => name === "Food & Dining")!.id
  const cash = paymentMethods.find(({ name }) => name === "Cash")!.id
  assert.equal(
    (await me.request("POST", "/parse-text", { rawText: " " })).status,
    400
  )
  const drafts = await me.data<
    { amount: number; category: number; description: string }[]
  >("POST", "/parse-text", { rawText: "paid 45 for lunch yesterday" })
  assert.equal(drafts[0].amount, 45)
  assert.equal(drafts[0].category, food)
  await me.data(
    "POST",
    "/add",
    {
      expenses: [
        {
          amount: 45,
          description: "Lunch",
          category: food,
          paymentMethod: cash,
          expenseDate: "2026-05-18T06:30:00Z",
        },
        {
          amount: 20,
          description: "Bus",
          category: await fixture.categoryId("Transportation"),
          expenseDate: "2026-01-02T12:00:00Z",
        },
      ],
    },
    201
  )
  for (const [query, count] of [
    ["?filter=today", 1],
    ["?filter=week", 1],
    ["?filter=year", 2],
    ["?filter=custom&startDate=2026-01-02&endDate=2026-01-02", 1],
    ["?filter=year&categoryId=" + food, 1],
    ["?filter=year&paymentMethodId=" + cash, 1],
    ["?filter=year&categoryId=0", 0],
  ] as const) {
    assert.equal(
      (await me.data<{ count: number }>("GET", query)).count,
      count,
      query
    )
  }
  const sorted = await me.data<{ expenses: { amount: string }[] }>(
    "GET",
    "?filter=year&sortBy=amount&sortOrder=asc"
  )
  assert.deepEqual(
    sorted.expenses.map(({ amount }) => Number(amount)),
    [20, 45]
  )
  assert.equal(
    (await me.request("GET", "?filter=custom&startDate=unknown")).status,
    400
  )
})
