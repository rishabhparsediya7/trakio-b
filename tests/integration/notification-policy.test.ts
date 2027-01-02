import assert from "node:assert/strict"
import test from "node:test"
import { testRouteApi } from "../helpers/testRouteApi"

test("policy edits require an operator and queued alerts respect opt-out", async (t) => {
  const { db, schema, createUser } = await testRouteApi(t, async (app) => {
    app.use(
      "/alerts",
      (await import("../../src/routes/notificationRouter")).default
    )
  })
  const user = await createUser("Member"),
    admin = await createUser("Operator")
  process.env.NOTIFICATION_ADMIN_IDS = admin.id
  const { notify } = await import("../../src/notifications/delivery")
  const { processNextDelivery } = await import("../../src/notifications/worker")
  const setting = { event: "reminder", channel: "email", enabled: false }
  const initialPreferences = await user.request<{
    data: {
      in_app: boolean
      push: boolean
      email: boolean
    }
  }>("GET", "/alerts/preferences", 200)
  assert.deepEqual(initialPreferences.data, {
    in_app: true,
    push: true,
    email: false,
  })
  await user.request("PATCH", "/alerts/preferences", 400, {})
  await user.request("PATCH", "/alerts/preferences", 400, { email: "yes" })
  const updatedPreferences = await user.request<{
    data: {
      in_app: boolean
      push: boolean
      email: boolean
    }
  }>("PATCH", "/alerts/preferences", 200, {
    in_app: false,
    push: false,
    email: true,
  })
  assert.deepEqual(updatedPreferences.data, {
    in_app: false,
    push: false,
    email: true,
  })
  await user.request("PATCH", "/alerts/policy", 403, setting)
  await admin.request("PATCH", "/alerts/policy", 400, {
    ...setting,
    event: "chat_message",
  })
  await user.request("PATCH", "/alerts/preferences", 200, { email: true })
  await notify(user.id, "Reminder", "Fixture", {}, "reminder")
  await user.request("PATCH", "/alerts/categories", 200, {
    category: "Reminders",
    channel: "email",
    enabled: false,
  })
  await processNextDelivery()
  await admin.request("PATCH", "/alerts/policy", 200, setting)
  await notify(user.id, "Reminder", "Fixture", {}, "reminder")
  const records = await db.select().from(schema.notificationDeliveries)
  assert.deepEqual(
    new Set(records.filter((r) => r.channel === "email").map((r) => r.reason)),
    new Set(["preference_or_ineligible", "policy_disabled"])
  )
  const outsider = await createUser("Other")
  const logs = await outsider.request<{ data: unknown[] }>(
    "GET",
    "/alerts/deliveries",
    200
  )
  assert.deepEqual(logs.data, [])
})
