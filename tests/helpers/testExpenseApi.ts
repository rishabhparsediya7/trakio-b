import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { TestContext } from "node:test"
import { eq } from "drizzle-orm"
import express from "express"
import type { expenses } from "../../src/db/schema"
import { testDatabase } from "./testDatabase"
import { testHttpServer } from "./testHttpServer"

export type PersonalExpense = typeof expenses.$inferSelect

export async function testExpenseApi(t: TestContext) {
  const { db, schema, cleanup } = await testDatabase(t)
  const { signAccessToken } = await import("../../src/utils/jwt")
  const { default: expenseRouter } = await import(
    "../../src/routes/expenseRouter"
  )
  const app = express()
  app.use(express.json())
  app.use("/api/expense", expenseRouter)
  const api = await testHttpServer(createServer(app), cleanup)
  type Method = Parameters<typeof api.request>[0]

  return {
    db,
    schema,
    async categoryId(name: string) {
      const [category] = await db
        .select({ id: schema.category.id })
        .from(schema.category)
        .where(eq(schema.category.name, name))
      assert.ok(category, `Missing seeded category ${name}`)
      return category.id
    },
    async createUser(firstName: string, budgetReminders = false) {
      const [user] = await db
        .insert(schema.users)
        .values({
          firstName,
          lastName: "Test",
          email: `${firstName.toLowerCase()}@example.invalid`,
          passwordHash: "disabled",
          isEmailVerified: true,
          budgetReminders,
        })
        .returning({ id: schema.users.id })

      function request<T>(method: Method, path: string, body?: object) {
        return api.request<T>(method, "/api/expense" + path, {
          body,
          token: signAccessToken(user.id, 120),
        })
      }

      return {
        id: user.id,
        request,
        async data<T>(
          method: Method,
          path: string,
          body?: object,
          status = 200
        ) {
          const response = await request<{
            success: boolean
            data: T
            message?: string
          }>(method, path, body)
          assert.equal(response.status, status, response.body.message ?? path)
          assert.equal(response.body.success, true, path)
          return response.body.data
        },
      }
    },
  }
}
