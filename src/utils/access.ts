import { and, eq, inArray } from "drizzle-orm"
import { db } from "../db"
import {
  groupMembers,
  groups,
  splitExpenseParticipants,
  splitExpenses,
} from "../db/schema"

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isUuid = (value: unknown): value is string =>
  typeof value === "string" && UUID.test(value)

// Every check fails closed: bad ids and database errors count as "no access".
const check = async (query: () => Promise<boolean>) => {
  try {
    return await query()
  } catch (error) {
    console.error("Access check failed:", error)
    return false
  }
}

/** True if every given user is a member of the group. */
export const areGroupMembers = async (groupId: unknown, userIds: unknown[]) => {
  const ids = [...new Set(userIds)]
  if (!isUuid(groupId) || ids.length === 0 || !ids.every(isUuid)) return false
  return check(async () => {
    const rows = await db
      .select({ userId: groupMembers.userId })
      .from(groupMembers)
      .where(
        and(
          eq(groupMembers.groupId, groupId),
          inArray(groupMembers.userId, ids as string[])
        )
      )
    return rows.length === ids.length
  })
}

export const isGroupMember = (groupId: unknown, userId: unknown) =>
  areGroupMembers(groupId, [userId])

export const isGroupCreator = async (groupId: unknown, userId: unknown) => {
  if (!isUuid(groupId) || !isUuid(userId)) return false
  return check(async () => {
    const rows = await db
      .select({ id: groups.id })
      .from(groups)
      .where(and(eq(groups.id, groupId), eq(groups.createdByUser, userId)))
    return rows.length > 0
  })
}

/** Creator, payer, participant, or (for group expenses) a group member. */
export const canViewSplitExpense = async (
  splitExpenseId: unknown,
  userId: unknown
) => {
  if (!isUuid(splitExpenseId) || !isUuid(userId)) return false
  return check(async () => {
    const [expense] = await db
      .select({
        createdBy: splitExpenses.createdBy,
        paidBy: splitExpenses.paidBy,
        groupId: splitExpenses.groupId,
      })
      .from(splitExpenses)
      .where(eq(splitExpenses.id, splitExpenseId))
    if (!expense) return false
    if (expense.createdBy === userId || expense.paidBy === userId) return true

    const participant = await db
      .select({ id: splitExpenseParticipants.id })
      .from(splitExpenseParticipants)
      .where(
        and(
          eq(splitExpenseParticipants.splitExpenseId, splitExpenseId),
          eq(splitExpenseParticipants.userId, userId)
        )
      )
    if (participant.length > 0) return true
    return expense.groupId ? isGroupMember(expense.groupId, userId) : false
  })
}
