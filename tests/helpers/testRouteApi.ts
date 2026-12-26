import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { TestContext } from "node:test"
import express, { type Express } from "express"
import { testDatabase } from "./testDatabase"
import { testHttpServer } from "./testHttpServer"

export async function testRouteApi(
  t: TestContext,
  mount: (app: Express) => Promise<void>
) {
  const { db, schema, cleanup } = await testDatabase(t)
  const { signAccessToken } = await import("../../src/utils/jwt")
  const app = express()
  app.use(express.json())
  await mount(app)
  const server = createServer(app)
  const api = await testHttpServer(server, cleanup)
  type Method = Parameters<typeof api.request>[0]

  return {
    db,
    schema,
    server,
    cleanup,
    async createUser(name: string) {
      const [user] = await db
        .insert(schema.users)
        .values({
          firstName: name,
          lastName: "Test",
          email: name.toLowerCase() + "@example.invalid",
          passwordHash: "disabled",
          isEmailVerified: true,
        })
        .returning({ id: schema.users.id })
      return {
        id: user.id,
        async request<T>(
          method: Method,
          path: string,
          status: number,
          body?: object
        ) {
          const response = await api.request<T>(method, path, {
            body,
            token: signAccessToken(user.id, 120),
          })
          assert.equal(response.status, status, method + " " + path)
          return response.body
        },
      }
    },
  }
}
