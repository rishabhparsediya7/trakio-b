import assert from "node:assert/strict"
import test from "node:test"
import { testRouteApi } from "../helpers/testRouteApi"

test("notification inbox and device registration stay scoped to the signed-in account", async (t) => {
  const { db, schema, createUser } = await testRouteApi(t, async (app) => {
    app.use(
      "/notifications",
      (await import("../../src/routes/notificationRouter")).default
    )
  })
  const owner = await createUser("Neha")
  const peer = await createUser("Rahul")
  const base = "/notifications"
  const token = "fixture-device-token"
  await owner.request("POST", base + "/register-token", 400, { token })
  await owner.request("POST", base + "/unregister-token", 400, {})
  await owner.request("POST", base + "/register-token", 200, {
    token,
    platform: "ios",
  })
  await owner.request("POST", base + "/register-token", 200, {
    token,
    platform: "android",
  })
  await peer.request("POST", base + "/register-token", 200, {
    token,
    platform: "ios",
  })
  await owner.request("POST", base + "/unregister-token", 200, { token })
  const devices = await db
    .select({ userId: schema.deviceTokens.userId })
    .from(schema.deviceTokens)
  assert.deepEqual(devices, [{ userId: peer.id }])

  const [earlier, latest, privateNote] = await db
    .insert(schema.notifications)
    .values([
      {
        userId: owner.id,
        title: "First",
        body: "Fixture",
        createdAt: "2025-01-01T01:00:00Z",
      },
      {
        userId: owner.id,
        title: "Second",
        body: "Fixture",
        createdAt: "2025-01-01T02:00:00Z",
      },
      {
        userId: peer.id,
        title: "Private",
        body: "Fixture",
        createdAt: "2025-01-01T03:00:00Z",
      },
    ])
    .returning({ id: schema.notifications.id })
  type Inbox = {
    notifications: { id: string; isRead: boolean }[]
    unreadCount: number
  }
  const inbox = base + "/me"
  const page = await owner.request<Inbox>(
    "GET",
    inbox + "?limit=1&offset=1",
    200
  )
  assert.deepEqual(
    page.notifications.map(({ id }) => id),
    [earlier.id]
  )
  assert.equal(page.unreadCount, 2)
  await owner.request("PATCH", base + "/" + latest.id + "/read", 200)
  assert.equal((await owner.request<Inbox>("GET", inbox, 200)).unreadCount, 1)
  await owner.request("PATCH", base + "/" + privateNote.id + "/read", 200)
  await owner.request("PATCH", inbox + "/read-all", 200)
  assert.equal((await owner.request<Inbox>("GET", inbox, 200)).unreadCount, 0)
  const peerInbox = await peer.request<Inbox>("GET", inbox, 200)
  assert.deepEqual(
    peerInbox.notifications.map(({ id, isRead }) => ({ id, isRead })),
    [{ id: privateNote.id, isRead: false }]
  )
  assert.equal(peerInbox.unreadCount, 1)

  const failedQuery = t.mock.method(db.$client, "query", () => {
    throw new Error("Database unavailable")
  })
  try {
    await owner.request("POST", base + "/register-token", 500, {
      token,
      platform: "ios",
    })
    await owner.request("POST", base + "/unregister-token", 500, { token })
    await owner.request("GET", inbox, 500)
    await owner.request("PATCH", base + "/" + latest.id + "/read", 500)
    await owner.request("PATCH", inbox + "/read-all", 500)
  } finally {
    failedQuery.mock.restore()
  }
})
