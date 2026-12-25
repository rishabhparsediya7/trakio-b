import assert from "node:assert/strict"
import test from "node:test"
import { eq } from "drizzle-orm"
import { waitForMail } from "../helpers/mailpit"
import { testRouteApi } from "../helpers/testRouteApi"

test("contact discovery, invite delivery and payment reminders respect invitation state", async (t) => {
  const { db, schema, server, cleanup, createUser } = await testRouteApi(
    t,
    async (app) => {
      app.use(
        "/friends",
        (await import("../../src/routes/friendRouter")).default
      )
      app.use("/groups", (await import("../../src/routes/groupRouter")).default)
      app.use("/split", (await import("../../src/routes/splitRouter")).default)
      app.use("/users", (await import("../../src/routes/usersRouter")).default)
      app.use(
        "/activity",
        (await import("../../src/routes/activityRouter")).default
      )
    }
  )
  const { initSocket, getIO } = await import("../../src/socket")
  initSocket(server)
  cleanup.push(() => getIO().close())
  const owner = await createUser("Neha")
  const registered = await createUser("Rahul")
  const email = "pending-contact@example.invalid"
  const {
    data: { person: guest, result },
  } = await owner.request<{
    data: { person: { id: string; isPlaceholder: boolean }; result: string }
  }>("POST", "/friends/invite", 200, { email, name: "Guest" })
  assert.equal(result, "invited")
  assert.equal(guest.isPlaceholder, true)
  assert.match((await waitForMail(email)).Subject, /invited you to Trakio/)
  await registered.request("POST", "/friends/request", 200, {
    friendId: owner.id,
  })

  type Contact = {
    id: string
    email: string | null
    relation: string | null
    isNew?: boolean
  }
  const suggestions = await owner.request<{ data: Contact[] }>(
    "GET",
    "/friends/suggestions",
    200
  )
  assert.equal(suggestions.data[0].id, registered.id)
  assert.equal(suggestions.data[0].relation, "received")
  await owner.request("POST", "/friends/request", 400, { friendId: owner.id })
  const phone = "+919876543210"
  await db
    .update(schema.users)
    .set({ phoneNumber: phone })
    .where(eq(schema.users.id, registered.id))
  const found = await owner.request<{ data: Contact[] }>(
    "GET",
    "/users/search?q=9876543210",
    200
  )
  assert.deepEqual(
    found.data.map(({ id, email }) => ({ id, email })),
    [{ id: registered.id, email: null }]
  )
  const viaPhone = await owner.request<{ data: Contact }>(
    "POST",
    "/users/resolve-contact",
    200,
    {
      email: "unmatched@example.invalid",
      phone,
    }
  )
  assert.equal(viaPhone.data.id, registered.id)
  assert.equal(viaPhone.data.email, null)
  assert.equal(viaPhone.data.isNew, false)

  const { data: group } = await owner.request<{ data: { id: string } }>(
    "POST",
    "/groups/create",
    200,
    {
      name: "Weekend",
      members: [guest.id, registered.id],
    }
  )
  const bill = {
    description: "Cafe <special>",
    totalAmount: 100,
    category: 1,
    paidBy: owner.id,
    participants: [owner.id, guest.id].map((userId) => ({ userId })),
  }
  await owner.request("POST", "/split/create", 201, {
    ...bill,
    groupId: group.id,
  })
  const splitMail = await waitForMail(
    email,
    undefined,
    "Neha Test added you to a split on Trakio"
  )
  assert.match(splitMail.HTML, /Cafe &lt;special&gt;/)
  const groupEntries = await owner.request<{
    data: { entries: { description: string }[] }
  }>(
    "GET",
    "/split/entries?groupId=" +
      group.id +
      "&friendId=" +
      guest.id +
      "&search=special",
    200
  )
  assert.deepEqual(
    groupEntries.data.entries.map(({ description }) => description),
    [bill.description]
  )
  const unread = await registered.request<{ data: { count: number } }>(
    "GET",
    "/activity/unread",
    200
  )
  assert.ok(unread.data.count > 0)
  await registered.request("POST", "/activity/seen", 200)
  assert.equal(
    (
      await registered.request<{ data: { count: number } }>(
        "GET",
        "/activity/unread",
        200
      )
    ).data.count,
    0
  )

  await owner.request("POST", "/split/create", 201, bill)
  const reminder = { friendId: guest.id }
  const notified = await owner.request<{ data: { amount: number } }>(
    "POST",
    "/split/remind",
    200,
    reminder
  )
  assert.equal(notified.data.amount, 100)
  assert.match(
    (await waitForMail(email, undefined, "Reminder: you owe Neha Test ₹100"))
      .Text,
    /₹100/
  )
  await owner.request("POST", "/split/remind", 429, reminder)
  await owner.request("POST", "/split/remind", 400, { friendId: registered.id })
  const { default: auth } = await import("../../src/services/authService")
  assert.equal(
    (await auth.findOrCreate(email, "Guest", "Test", "")).success,
    true
  )
  const pending = await owner.request<{ message: string }>(
    "POST",
    "/split/remind",
    403,
    reminder
  )
  assert.match(pending.message, /invitation to be accepted/)
  await owner.request("POST", "/friends/cancel", 200, reminder)
  await owner.request("POST", "/friends/cancel", 404, reminder)
})
