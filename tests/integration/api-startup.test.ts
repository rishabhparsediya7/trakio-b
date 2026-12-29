import assert from "node:assert/strict"
import { once } from "node:events"
import test from "node:test"
import { testDatabase } from "../helpers/testDatabase"

test("the real API serves readiness, routes and normalized timestamps", async (t) => {
  const { db, schema, cleanup } = await testDatabase(t)
  process.env.PORT = "0"
  process.env.RELEASE_REVISION = "test-revision"
  const { httpServer } = await import("../../src/index")
  const { getIO } = await import("../../src/socket")
  const { signAccessToken } = await import("../../src/utils/jwt")
  cleanup.push(() => getIO().close())
  if (!httpServer.listening) await once(httpServer, "listening")
  const address = httpServer.address()
  assert.ok(address && typeof address !== "string")
  const base = "http://127.0.0.1:" + address.port

  const root = await fetch(base + "/", {
    headers: { origin: "https://example.invalid" },
  })
  assert.equal(root.status, 200)
  assert.equal(root.headers.get("access-control-allow-origin"), "*")
  assert.deepEqual(await root.json(), {
    message: "Welcome to the Master Server",
  })
  const ready = await fetch(base + "/readyz")
  assert.equal(ready.status, 200)
  assert.deepEqual(await ready.json(), {
    status: "ready",
    revision: "test-revision",
  })
  delete process.env.RELEASE_REVISION
  try {
    const localReady = await fetch(base + "/readyz")
    assert.equal(localReady.status, 200)
    assert.deepEqual(await localReady.json(), {
      status: "ready",
      revision: "local",
    })
  } finally {
    process.env.RELEASE_REVISION = "test-revision"
  }
  const deletionPage = await fetch(base + "/delete-account")
  assert.equal(deletionPage.status, 200)
  assert.match(await deletionPage.text(), /delete.*account/i)

  const [user] = await db
    .insert(schema.users)
    .values({
      firstName: "Neha",
      lastName: "Test",
      email: "startup@example.invalid",
      passwordHash: "disabled",
      createdAt: "2025-01-02T06:30:00+05:30",
    })
    .returning({ id: schema.users.id })
  const profile = await fetch(base + "/api/users/me", {
    headers: { Authorization: "Bearer " + signAccessToken(user.id, 120) },
  })
  assert.equal(profile.status, 200)
  assert.equal(
    (await profile.json()).data.createdAt,
    "2025-01-02T01:00:00.000Z"
  )

  const failure = t.mock.method(db, "execute", async () => {
    throw new Error("Database unavailable")
  })
  try {
    const unavailable = await fetch(base + "/readyz")
    assert.equal(unavailable.status, 503)
    assert.deepEqual(await unavailable.json(), { status: "unavailable" })
  } finally {
    failure.mock.restore()
  }
})
