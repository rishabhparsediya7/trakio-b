import assert from "node:assert/strict"
import type { TestContext } from "node:test"
import type { MulticastMessage } from "firebase-admin/messaging"
import { testExpenseApi, type PersonalExpense } from "./testExpenseApi"

export async function budgetReminderFixture(t: TestContext, initialDate: Date) {
  process.env.APP_TIMEZONE = "Asia/Kolkata"
  t.mock.timers.enable({ apis: ["Date"], now: initialDate })

  const { db, schema, createUser, categoryId } = await testExpenseApi(t)
  const { default: budgetService } = await import(
    "../../src/services/budgetService"
  )
  const { default: firebase } = await import("../../src/firebaseAdmin")
  const user = await createUser("Neha")
  const food = await categoryId("Food & Dining")
  const token = "fixture-budget-device"
  const delivery = t.mock.method(
    firebase.messaging(),
    "sendEachForMulticast",
    async (message: MulticastMessage) => ({
      successCount: message.tokens.length,
      failureCount: 0,
      responses: message.tokens.map(() => ({ success: true })),
    })
  )
  await db
    .insert(schema.deviceTokens)
    .values({ userId: user.id, platform: "android", token })

  // Observe and await the real background check before asserting on delivery.
  const checks = t.mock.method(budgetService, "check")
  async function save<T>(
    method: "POST" | "PUT",
    path: string,
    body: object,
    status: number
  ) {
    const previous = checks.mock.callCount()
    const result = await user.data<T>(method, path, body, status)
    assert.equal(checks.mock.callCount(), previous + 1)
    await checks.mock.calls[previous].result
    const { processNextDelivery } = await import(
      "../../src/notifications/worker"
    )
    while (await processNextDelivery()) {}
    return result
  }
  async function add(amount: number, category: number, date: Date) {
    const [expense] = await save<PersonalExpense[]>(
      "POST",
      "/add",
      {
        expenses: [
          {
            amount,
            category,
            description: "Budget fixture",
            expenseDate: date.toISOString(),
          },
        ],
      },
      201
    )
    return expense.id
  }
  const edit = (id: string, amount: number) =>
    save("PUT", `/${id}`, { amount }, 200)
  const reminders = () =>
    delivery.mock.calls.map(({ arguments: [message] }) => {
      assert.deepEqual(message.tokens, [token])
      assert.equal(message.data?.type, "budget")
      return {
        title: message.notification?.title,
        body: message.notification?.body,
        category: message.data?.categoryId ?? null,
      }
    })

  return { db, schema, user, food, categoryId, add, edit, reminders }
}
