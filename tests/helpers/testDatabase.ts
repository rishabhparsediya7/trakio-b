// Run each integration test file in its own Node test worker. The app
// initializes its pool at import time, so import it after setting DB_NAME.
import "dotenv/config"
import { randomUUID } from "node:crypto"
import type { TestContext } from "node:test"
import pg from "pg"
import { migrate } from "drizzle-orm/node-postgres/migrator"

export async function testDatabase(t: TestContext) {
  const name = "trakio_test_" + randomUUID().replace(/-/g, "")
  const admin = new pg.Client({
    host: "127.0.0.1",
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: "postgres",
    ssl: false,
  })
  await admin.connect()
  await admin.query(`CREATE DATABASE "${name}"`)
  const cleanup: (() => Promise<unknown>)[] = []
  t.after(async () => {
    for (const close of cleanup.reverse()) await close()
    await admin.query(`DROP DATABASE "${name}"`)
    await admin.end()
  })
  Object.assign(process.env, {
    DB_HOST: "127.0.0.1",
    DB_SSL: "false",
    DB_NAME: name,
    JWT_SECRET: randomUUID(),
    CATEGORY_MODEL: "off",
  })
  const { db, schema } = await import("../../src/db")
  cleanup.push(() => db.$client.end())
  await migrate(db, { migrationsFolder: "src/db/migrations" })
  return { db, schema, cleanup }
}
