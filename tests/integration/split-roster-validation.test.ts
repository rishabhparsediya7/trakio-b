import assert from "node:assert/strict"
import test from "node:test"
import { testRouteApi } from "../helpers/testRouteApi"

test("invalid participant rosters are rejected before creating or editing a split", async (t) => {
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
  initSocket(server)
  cleanup.push(() => getIO().close())

  const payer = await createUser("Neha")
  const member = await createUser("Rahul")
  const outsider = await createUser("Aman")
  const { data: group } = await payer.request<{ data: { id: string } }>(
    "POST",
    "/api/group/create",
    200,
    { name: "Trip", members: [member.id] }
  )
  const bill = {
    description: "Dinner",
    splitType: "equal",
    totalAmount: 100,
    paidBy: payer.id,
    participants: [{ userId: payer.id }, { userId: member.id }],
  }
  const groupBill = { ...bill, groupId: group.id }
  const duplicate = {
    participants: [...bill.participants, { userId: member.id }],
  }
  const noPositiveShare = {
    splitType: "exact",
    participants: [
      { userId: payer.id, value: 100 },
      { userId: member.id, value: 0 },
    ],
  }
  const outsideGroup = {
    participants: [{ userId: payer.id }, { userId: outsider.id }],
  }
  const path = "/api/split/create"
  for (const [changes, status, message] of [
    [duplicate, 400, "A person is listed more than once"],
    [
      { participants: [{ userId: payer.id }] },
      400,
      "Split it with at least one other person",
    ],
    [noPositiveShare, 400, "Split it with at least one other person"],
    [outsideGroup, 403, "Only current group members can be included"],
  ] as const) {
    assert.deepEqual(
      await payer.request("POST", path, status, { ...groupBill, ...changes }),
      {
        success: false,
        message,
      }
    )
  }
  assert.deepEqual(await outsider.request("POST", path, 403, bill), {
    success: false,
    message: "Not allowed",
  })
  assert.equal(await db.$count(schema.splitExpenses), 0)
  assert.equal(await db.$count(schema.splitExpenseParticipants), 0)
  assert.equal(await db.$count(schema.expenseHistory), 0)

  const { data: created } = await payer.request<{
    data: { id: string; categoryId: number }
  }>("POST", path, 201, groupBill)
  // The expected category is identified by its name so the fixture is independent of seed order.
  const categories = await db.select().from(schema.category)
  const food = categories.find(({ name }) => name === "Food & Dining")
  assert.ok(food)
  assert.equal(created.categoryId, food.id)
  const update = `/api/split/${created.id}`
  const snapshot = async () => ({
    expenses: await db.select().from(schema.splitExpenses),
    participants: await db
      .select()
      .from(schema.splitExpenseParticipants)
      .orderBy(schema.splitExpenseParticipants.userId),
    history: await db.select().from(schema.expenseHistory),
  })
  const before = await snapshot()
  assert.equal(before.history.length, 1)
  for (const [changes, status, message] of [
    [duplicate, 400, "A person is listed more than once"],
    [noPositiveShare, 400, "Split it with at least one other person"],
    [outsideGroup, 403, "Only current group members can be included"],
  ] as const) {
    assert.deepEqual(
      await payer.request("PUT", update, status, {
        ...bill,
        ...changes,
        version: 1,
      }),
      { success: false, message }
    )
  }
  assert.deepEqual(await snapshot(), before)
})
