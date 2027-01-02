import assert from "node:assert/strict"
import test from "node:test"
import type { MulticastMessage } from "firebase-admin/messaging"
import { testRouteApi } from "../helpers/testRouteApi"

test("push delivery persists the inbox and retires only invalid device registrations", async (t) => {
  const { db, schema, createUser } = await testRouteApi(t, async (app) => {
    app.use("/friends", (await import("../../src/routes/friendRouter")).default)
  })
  const { default: firebase } = await import("../../src/firebaseAdmin")
  const recipient = await createUser("Neha")
  const other = await createUser("Rahul")
  await db.insert(schema.deviceTokens).values([
    { userId: recipient.id, token: "old", platform: "android" },
    { userId: recipient.id, token: "working", platform: "ios" },
    { userId: other.id, token: "other", platform: "android" },
  ])
  const delivery = t.mock.method(
    firebase.messaging(),
    "sendEachForMulticast",
    async (message: MulticastMessage) => ({
      successCount: 1,
      failureCount: 1,
      responses: message.tokens.map((token) =>
        token === "old"
          ? {
              success: false,
              error: { code: "messaging/registration-token-not-registered" },
            }
          : { success: true }
      ),
    })
  )
  await other.request("POST", "/friends/request", 200, {
    friendId: recipient.id,
  })
  const { processNextDelivery } = await import("../../src/notifications/worker")
  while (await processNextDelivery()) {}
  const sent = delivery.mock.calls[0].arguments[0]
  assert.deepEqual(sent.data, { senderId: other.id, type: "splink_request" })
  assert.deepEqual(
    new Set(delivery.mock.calls.flatMap((call) => call.arguments[0].tokens)),
    new Set(["old", "working"])
  )
  const devices = await db.select().from(schema.deviceTokens)
  assert.deepEqual(
    new Set(devices.map(({ token }) => token)),
    new Set(["working", "other"])
  )
  const [entry] = await db.select().from(schema.notifications)
  assert.equal(entry.userId, recipient.id)
  assert.equal(entry.title, "New friend request")
  delivery.mock.restore()

  const failed = t.mock.method(
    firebase.messaging(),
    "sendEachForMulticast",
    async () => {
      throw new Error("FCM unavailable")
    }
  )

  const { default: activity } = await import(
    "../../src/services/activityService"
  )
  await activity.log({
    userId: other.id,
    action: "fixture",
    description: "Fixture activity",
    push: {
      to: [recipient.id, recipient.id, other.id],
      title: "Quiet",
      body: "Fixture",
      type: "budget",
    },
  })
  assert.equal(await processNextDelivery(), true)
  assert.equal(failed.mock.callCount(), 1)
  const [pending] = (
    await db.select().from(schema.notificationDeliveries)
  ).filter((row) => row.status === "queued")
  assert.equal(pending.attempts, 1)
  assert.equal(await processNextDelivery(), false)
  failed.mock.restore()
  t.mock.method(firebase.messaging(), "sendEachForMulticast", async () => ({
    responses: [{ success: true }],
  }))
  const { eq } = await import("drizzle-orm")
  await db
    .update(schema.notificationDeliveries)
    .set({ availableAt: new Date(0) })
    .where(eq(schema.notificationDeliveries.id, pending.id))
  assert.equal(await processNextDelivery(), true)
  const [done] = await db
    .select()
    .from(schema.notificationDeliveries)
    .where(eq(schema.notificationDeliveries.id, pending.id))
  assert.equal(done.status, "accepted")
  assert.equal(done.attempts, 2)
  assert.equal(await db.$count(schema.notifications), 1)
})
