import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import type { TestContext } from "node:test"
import bcrypt from "bcrypt"
import express, { type Express } from "express"
import { testDatabase } from "./testDatabase"
import { testHttpServer } from "./testHttpServer"

interface Session {
  userId: string
  token: string
  refreshToken: string
}

export async function testAuthApi(
  t: TestContext,
  mount?: (app: Express) => Promise<void>
) {
  const { db, schema, cleanup } = await testDatabase(t)
  const { default: authRouter } = await import("../../src/routes/authRouter")
  const { default: usersRouter } = await import("../../src/routes/usersRouter")
  const app = express()
  app.use(express.json())
  app.use("/api/auth", authRouter)
  app.use("/api/users", usersRouter)
  await mount?.(app)
  const api = await testHttpServer(createServer(app), cleanup)

  return {
    db,
    schema,
    api,
    async createVerifiedUser() {
      const email = `auth-${randomUUID()}@example.invalid`
      const password = randomUUID()
      const [user] = await db
        .insert(schema.users)
        .values({
          email,
          firstName: "Neha",
          lastName: "Test",
          passwordHash: await bcrypt.hash(password, 4),
          isEmailVerified: true,
          provider: "email",
        })
        .returning({ id: schema.users.id })
      return { id: user.id, email, password }
    },
    login(email: string, password: string) {
      return api.post<Session>("/api/auth/login", { email, password })
    },
    refresh(refreshToken: string, accessToken?: string) {
      return api.post<Session>(
        "/api/auth/refresh",
        { refreshToken },
        accessToken
      )
    },
    async expectRejectedPost(
      path: string,
      body: object,
      status: 400 | 401 | 429,
      message: string
    ) {
      const response = await api.request("POST", path, { body })
      assert.equal(response.status, status, path)
      assert.deepEqual(response.body, { success: false, message }, path)
    },
  }
}
