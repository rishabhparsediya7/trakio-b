import { createServer } from "node:http"
import type { TestContext } from "node:test"
import express, { type RequestHandler } from "express"
import { testDatabase } from "./testDatabase"
import { testHttpServer } from "./testHttpServer"

interface SettlementResult {
  batchId: string
  payments: {
    id: string
    groupId: string | null
    payerId: string
    payeeId: string
    amount: number
  }[]
}

type SettlementResponse =
  | { success: true; data: SettlementResult }
  | { success: false; message: string }

export async function settlementFixture(
  t: TestContext,
  scope: "direct" | "group",
  beforeSettlement?: RequestHandler
) {
  const { db, schema, cleanup } = await testDatabase(t)
  const { signAccessToken } = await import("../../src/utils/jwt")
  const { initSocket, getIO } = await import("../../src/socket")
  const { getPositions, sumParts } = await import(
    "../../src/services/balanceService"
  )
  const { default: splitRouter } = await import("../../src/routes/splitRouter")

  const [creditor, debtor] = await db
    .insert(schema.users)
    .values(
      ["Rahul", "Neha"].map((firstName) => ({
        firstName,
        lastName: "Test",
        email: `${firstName.toLowerCase()}@example.invalid`,
        passwordHash: "disabled",
        isEmailVerified: true,
      }))
    )
    .returning({ id: schema.users.id })
  await db.insert(schema.friends).values([
    { userId: creditor.id, friendId: debtor.id, status: "accepted" },
    { userId: debtor.id, friendId: creditor.id, status: "accepted" },
  ])

  let groupId: string | null = null
  if (scope === "group") {
    const [group] = await db
      .insert(schema.groups)
      .values({
        createdByUser: creditor.id,
        name: "Settlement test group",
        simplifyDebts: false,
      })
      .returning({ id: schema.groups.id })
    groupId = group.id
    await db.insert(schema.groupMembers).values([
      { groupId, userId: creditor.id },
      { groupId, userId: debtor.id },
    ])
  }

  const [expense] = await db
    .insert(schema.splitExpenses)
    .values({
      createdBy: creditor.id,
      paidBy: creditor.id,
      groupId,
      description: "Dinner",
      totalAmount: "150.10",
    })
    .returning({ id: schema.splitExpenses.id })
  await db.insert(schema.splitExpenseParticipants).values([
    {
      splitExpenseId: expense.id,
      userId: creditor.id,
      amountOwed: "75.05",
      isPayer: true,
    },
    { splitExpenseId: expense.id, userId: debtor.id, amountOwed: "75.05" },
  ])

  const app = express()
  const path = "/api/split/settle"
  app.use(express.json())
  if (beforeSettlement) app.post(path, beforeSettlement)
  app.use("/api/split", splitRouter)
  const server = createServer(app)
  initSocket(server)
  const api = await testHttpServer(server, cleanup)
  cleanup.push(() => getIO().close())
  const token = signAccessToken(debtor.id, 300)

  return {
    creditorId: creditor.id,
    debtorId: debtor.id,
    groupId,
    settle(amount: number) {
      return api.request<SettlementResponse>("POST", path, {
        body: { friendId: creditor.id, groupId, amount },
        token,
      })
    },
    payments: () => db.select().from(schema.settlements),
    async balances() {
      const [debtorPositions, creditorPositions] = await Promise.all([
        getPositions(debtor.id),
        getPositions(creditor.id),
      ])
      return {
        debtor: sumParts(debtorPositions.get(creditor.id)),
        creditor: sumParts(creditorPositions.get(debtor.id)),
      }
    },
  }
}
