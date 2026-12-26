import assert from "node:assert/strict"
import test from "node:test"
import { eq } from "drizzle-orm"
import { testRouteApi } from "../helpers/testRouteApi"

test("only the group creator can remove a member and their balances must be settled", async (t) => {
  const { db, schema, server, cleanup, createUser } = await testRouteApi(
    t,
    async (app) => {
      app.use(
        "/api/group",
        (await import("../../src/routes/groupRouter")).default
      )
      app.use(
        "/api/split",
        (await import("../../src/routes/splitRouter")).default
      )
    }
  )
  const { initSocket, getIO } = await import("../../src/socket")
  const { default: groups } = await import("../../src/services/groupService")
  initSocket(server)
  cleanup.push(() => getIO().close())

  const creator = await createUser("Neha")
  const member = await createUser("Rahul")
  const target = await createUser("Aman")
  const outsider = await createUser("Mira")
  const { data: group } = await creator.request<{ data: { id: string } }>(
    "POST",
    "/api/group/create",
    200,
    { name: "Trip", members: [member.id, target.id] }
  )
  const path = "/api/group/removeMembers"
  const removeTarget = { groupId: group.id, members: [target.id] }
  const denied = { success: false, message: "Not allowed" }
  const departures = () =>
    db
      .select()
      .from(schema.groupDepartures)
      .where(eq(schema.groupDepartures.groupId, group.id))
  const roster = async () =>
    new Set(
      (
        await db
          .select({ id: schema.groupMembers.userId })
          .from(schema.groupMembers)
          .where(eq(schema.groupMembers.groupId, group.id))
      ).map(({ id }) => id)
    )
  const fullRoster = new Set([creator.id, member.id, target.id])

  assert.deepEqual(
    await member.request("POST", path, 403, removeTarget),
    denied
  )
  assert.deepEqual(
    await member.request("POST", path, 403, {
      groupId: group.id,
      members: [member.id, target.id],
    }),
    denied
  )
  assert.deepEqual(
    await outsider.request("POST", path, 403, removeTarget),
    denied
  )
  assert.deepEqual(
    await creator.request("POST", path, 403, {
      ...removeTarget,
      groupId: "invalid-group-id",
    }),
    denied
  )
  await assert.rejects(groups.removeMembers(group.id, [target.id], member.id), {
    status: 403,
    message: "Not allowed",
  })

  const failedQuery = t.mock.method(db.$client, "query", () => {
    throw new Error("Fixture database unavailable")
  })
  try {
    assert.deepEqual(
      await creator.request("POST", path, 403, removeTarget),
      denied
    )
  } finally {
    failedQuery.mock.restore()
  }
  assert.deepEqual(await roster(), fullRoster)
  assert.deepEqual(await departures(), [])

  await creator.request("POST", "/api/split/create", 201, {
    groupId: group.id,
    description: "Hotel",
    category: 1,
    splitType: "equal",
    totalAmount: 120,
    paidBy: creator.id,
    participants: [{ userId: creator.id }, { userId: target.id }],
  })
  assert.deepEqual(await creator.request("POST", path, 400, removeTarget), {
    success: false,
    message: "Settle all balances first",
  })
  assert.deepEqual(await roster(), fullRoster)
  assert.deepEqual(await departures(), [])

  const { data: payment } = await target.request<{
    data: { payments: { amount: number }[] }
  }>("POST", "/api/split/settle", 201, {
    groupId: group.id,
    friendId: creator.id,
  })
  assert.deepEqual(
    payment.payments.map(({ amount }) => amount),
    [60]
  )
  await creator.request("POST", path, 200, removeTarget)
  assert.deepEqual(await roster(), new Set([creator.id, member.id]))
  const removed = await departures()
  assert.deepEqual(
    removed.map(({ userId }) => userId),
    [target.id]
  )
  const former = await target.request<{ data: { leftAt: string } }>(
    "GET",
    `/api/group/details/${group.id}`,
    200
  )
  assert.ok(former.data.leftAt)
  assert.deepEqual(await creator.request("POST", path, 400, removeTarget), {
    success: false,
    message: "Not in this group",
  })
  assert.equal((await departures()).length, 1)
})
