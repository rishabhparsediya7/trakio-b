import assert from "node:assert/strict"
import test from "node:test"
import { and, eq } from "drizzle-orm"
import { budgetReminderFixture } from "../helpers/budgetReminderFixture"

test("expense changes send each budget reminder once per limit and month", async (t) => {
  const may = new Date("2026-05-15T06:30:00.000Z")
  const june = new Date("2026-06-15T06:30:00.000Z")
  const {
    db,
    schema,
    user,
    food,
    categoryId,
    add,
    edit,
    reminders: messages,
  } = await budgetReminderFixture(t, may)
  const transport = await categoryId("Transportation")
  const reminders = () =>
    messages().map(({ title, category }) => ({ title, category }))

  const limitPath = `/limits/${food}`
  await user.data("PUT", "/plan", { income: 600, budget: 200, reminders: true })
  await user.data("PUT", limitPath, { amount: 100 })

  await add(150, food, new Date("2026-04-20T06:30:00.000Z"))
  const meal = await add(79, food, may)
  assert.deepEqual(reminders(), [])

  const foodWarning = {
    title: "80% of your Food budget used",
    category: String(food),
  }
  const foodReached = {
    title: "Your Food budget is used up",
    category: String(food),
  }
  await edit(meal, 80)
  assert.deepEqual(reminders(), [foodWarning])
  await edit(meal, 85)
  assert.deepEqual(reminders(), [foodWarning])
  await edit(meal, 100)
  assert.deepEqual(reminders(), [foodWarning, foodReached])

  const travel = await add(60, transport, may)
  const overallWarning = {
    title: "80% of your May budget used",
    category: null,
  }
  const overallReached = { title: "Your May budget is used up", category: null }
  assert.deepEqual(reminders(), [foodWarning, foodReached, overallWarning])
  await edit(travel, 100)
  const mayReminders = [
    foodWarning,
    foodReached,
    overallWarning,
    overallReached,
  ]
  await edit(travel, 105)
  assert.deepEqual(reminders(), mayReminders)

  await user.data("PUT", "/plan", { reminders: false })
  t.mock.timers.setTime(june.getTime())
  const nextMeal = await add(80, food, june)
  assert.deepEqual(reminders(), mayReminders)
  await user.data("PUT", "/plan", { reminders: true })
  await edit(nextMeal, 80)
  assert.deepEqual(reminders(), [...mayReminders, foodWarning])

  const rows = await db
    .select({
      month: schema.budgetReminders.month,
      categoryId: schema.budgetReminders.categoryId,
      level: schema.budgetReminders.level,
    })
    .from(schema.budgetReminders)
    .where(eq(schema.budgetReminders.userId, user.id))
    .orderBy(schema.budgetReminders.month, schema.budgetReminders.categoryId)
  assert.deepEqual(rows, [
    { month: "2026-05", categoryId: 0, level: 100 },
    { month: "2026-05", categoryId: food, level: 100 },
    { month: "2026-06", categoryId: food, level: 80 },
  ])

  await user.data("PUT", limitPath, { amount: null })
  await edit(nextMeal, 100)
  assert.deepEqual(reminders(), [...mayReminders, foodWarning])
  assert.equal(
    await db.$count(
      schema.notifications,
      and(
        eq(schema.notifications.userId, user.id),
        eq(schema.notifications.type, "budget")
      )
    ),
    0
  )
})
