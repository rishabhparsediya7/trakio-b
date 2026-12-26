import assert from "node:assert/strict"
import test from "node:test"
import { testExpenseApi, type PersonalExpense } from "../helpers/testExpenseApi"

interface ExpensePage {
  count: number
  total: string | number
  expenses: Pick<PersonalExpense, "id">[]
}

test("personal expense edits preserve ownership and update monthly spending", async (t) => {
  const fixture = await testExpenseApi(t)
  const owner = await fixture.createUser("Neha")
  const other = await fixture.createUser("Rahul")
  const food = await fixture.categoryId("Food & Dining")
  const transport = await fixture.categoryId("Transportation")
  const february = "?filter=month&month=2&year=2024&source=personal"
  const march = "?filter=month&month=3&year=2024&source=personal"

  const [expense] = await owner.data<PersonalExpense[]>(
    "POST",
    "/add",
    {
      expenses: [
        {
          amount: 123.45,
          description: "Lunch",
          category: food,
          expenseDate: "2024-02-15T10:00:00.000Z",
        },
      ],
    },
    201
  )
  const path = `/${expense.id}`
  const original = await owner.data<ExpensePage>("GET", february)
  assert.equal(original.count, 1)
  assert.equal(Number(original.total), 123.45)
  assert.equal(original.expenses[0].id, expense.id)
  assert.equal(expense.userId, owner.id)

  const invalid = await owner.request("PUT", path, { amount: 0 })
  assert.equal(invalid.status, 400)
  assert.deepEqual(invalid.body, {
    success: false,
    message: "Amount must be a positive number",
  })
  for (const denied of [
    await other.request("PUT", path, { amount: 1 }),
    await other.request("DELETE", path),
  ]) {
    assert.equal(denied.status, 404)
    assert.deepEqual(denied.body, {
      success: false,
      message: "Expense not found",
    })
  }
  assert.deepEqual(await owner.data<ExpensePage>("GET", february), original)
  assert.equal((await other.data<ExpensePage>("GET", february)).count, 0)

  const edited = await owner.data<PersonalExpense>("PUT", path, {
    description: "Revised receipt",
    category: transport,
    categoryPicked: true,
    expenseDate: "2024-03-05T10:00:00.000Z",
  })
  assert.equal(edited.id, expense.id)
  assert.equal(edited.userId, owner.id)
  assert.equal(edited.amount, "123.45")
  const amountEdit = await owner.data<PersonalExpense>("PUT", path, {
    amount: 160.75,
  })
  assert.equal(amountEdit.amount, "160.75")
  assert.equal(amountEdit.description, "Revised receipt")
  assert.equal(amountEdit.categoryId, transport)
  assert.equal(
    new Date(amountEdit.expenseDate).toISOString(),
    "2024-03-05T10:00:00.000Z"
  )

  const learned = await owner.data<{ categoryId: number }>(
    "POST",
    "/guess-category",
    {
      note: "Revised receipt",
    }
  )
  assert.equal(learned.categoryId, transport)
  assert.equal((await owner.data<ExpensePage>("GET", february)).count, 0)
  const current = await owner.data<ExpensePage>("GET", march)
  assert.equal(current.count, 1)
  assert.equal(Number(current.total), 160.75)
  const summary = await owner.data<{ personal: number }>(
    "GET",
    "/summary?month=3&year=2024"
  )
  assert.equal(summary.personal, 160.75)

  await owner.data("DELETE", path)
  const empty = await owner.data<ExpensePage>("GET", march)
  assert.equal(empty.count, 0)
  assert.equal(Number(empty.total), 0)
})
