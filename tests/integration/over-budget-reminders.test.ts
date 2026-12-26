import assert from "node:assert/strict"
import test from "node:test"
import { eq } from "drizzle-orm"
import { budgetReminderFixture } from "../helpers/budgetReminderFixture"

test("skipping past a budget limit reports the overspend once and uses the local month-end wording", async (t) => {
  // 19:00 UTC is already the next day in India.
  const nextToLastDay = new Date("2026-05-29T19:00:00.000Z")
  const lastDay = new Date("2026-05-30T19:00:00.000Z")
  const { db, schema, user, food, categoryId, add, edit, reminders } =
    await budgetReminderFixture(t, nextToLastDay)
  const transport = await categoryId("Transportation")

  const emptyPlan = await user.request("PUT", "/plan", {})
  assert.deepEqual(emptyPlan, {
    status: 400,
    body: { success: false, message: "Nothing to update" },
  })
  await user.data("PUT", "/plan", { income: 600, budget: 200, reminders: true })
  await user.data("PUT", `/limits/${food}`, { amount: 100 })
  await user.data("PUT", `/limits/${transport}`, { amount: 50 })

  const meal = await add(80, food, nextToLastDay)
  const foodWarning = {
    title: "80% of your Food budget used",
    body: "₹20 left until tomorrow.",
    category: String(food),
  }
  assert.deepEqual(reminders(), [foodWarning])

  t.mock.timers.setTime(lastDay.getTime())
  const travel = await add(40, transport, lastDay)
  const transportWarning = {
    title: "80% of your Transportation budget used",
    body: "₹10 left for today.",
    category: String(transport),
  }
  assert.deepEqual(reminders(), [foodWarning, transportWarning])

  await edit(meal, 105)
  const foodOver = {
    title: "Food is ₹5 over budget",
    body: "You planned ₹100 for May.",
    category: String(food),
  }
  assert.deepEqual(reminders(), [foodWarning, transportWarning, foodOver])

  await edit(travel, 100)
  const overBudget = [
    foodWarning,
    transportWarning,
    foodOver,
    {
      title: "Transportation is ₹50 over budget",
      body: "You planned ₹50 for May.",
      category: String(transport),
    },
    {
      title: "You’re ₹5 over your May budget",
      body: "You planned ₹200 for May.",
      category: null,
    },
  ]
  assert.deepEqual(reminders(), overBudget)
  await edit(travel, 110)
  assert.deepEqual(reminders(), overBudget)

  const ledger = await db
    .select()
    .from(schema.budgetReminders)
    .where(eq(schema.budgetReminders.userId, user.id))
  assert.equal(ledger.length, 3)
  assert.ok(
    ledger.every(({ month, level }) => month === "2026-05" && level === 100)
  )
})
