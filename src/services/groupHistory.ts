import { and, eq, isNull, sql, SQL } from "drizzle-orm"
import { db } from "../db"
import {
  groupDepartures,
  groupMembers,
  groups,
  splitExpenses,
  splitExpenseParticipants,
} from "../db/schema"
import { isUuid } from "../utils/access"
import { HttpError } from "../utils/http"
import type { Executor } from "./balanceService"
import { visibleDirectEntry } from "./directInvitations"

export const openDeparture = (userId: string) =>
  and(
    eq(groupDepartures.userId, userId),
    isNull(groupDepartures.rejoinedAt),
    isNull(groupDepartures.deletedAt)
  )

/** Active membership grants writes. A visible departure grants history only. */
export const readGroup = async (groupId: string, userId: string) => {
  if (!isUuid(groupId)) throw new HttpError(404, "Group not found")
  const [active] = await db
    .select({ group: groups })
    .from(groupMembers)
    .innerJoin(groups, eq(groups.id, groupMembers.groupId))
    .where(
      and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId))
    )
  if (active) return { group: active.group, leftAt: null, memberIds: null }
  const [past] = await db
    .select()
    .from(groupDepartures)
    .where(and(openDeparture(userId), eq(groupDepartures.groupId, groupId)))
  if (!past) throw new HttpError(403, "Not allowed")
  return past
}

// Server timestamps only. A backdated bill must never bypass a departure.
export const duringMembership = (userId: string, group: SQL, at: SQL) =>
  sql`NOT EXISTS (
    SELECT 1 FROM "groupDepartures" gap
    WHERE gap.user_id = ${userId} AND gap.group_id = ${group}
      AND gap.left_at <= ${at}
      AND (gap.rejoined_at IS NULL OR gap.rejoined_at > ${at})
  )`

export const visibleExpense = (userId: string, alias: SQL) =>
  sql`${duringMembership(userId, sql`${alias}.group_id`, sql`${alias}.created_at`)}
      AND ${duringMembership(userId, sql`${alias}.group_id`, sql`${alias}.updated_at`)} AND ${visibleDirectEntry(userId, "expense", sql`${alias}.id`)}`

/** Serialize group membership changes with ledger writes, including undo. */
export const lockGroup = async (
  tx: Executor,
  groupId: string,
  actor: string
) => {
  const [group] = await tx
    .select()
    .from(groups)
    .where(eq(groups.id, groupId))
    .for("update")
  const members = await tx
    .select({ id: groupMembers.userId })
    .from(groupMembers)
    .where(eq(groupMembers.groupId, groupId))
    .orderBy(groupMembers.createdAt, groupMembers.id)
  const memberIds = members.map((m) => m.id)
  if (!group || !memberIds.includes(actor))
    throw new HttpError(403, "Not allowed")
  return { group, memberIds }
}

/** A rejoin permits new expenses, never reopening the member's settled past. */
export const previouslySettled = (group: SQL, at: SQL, people: SQL) =>
  sql`EXISTS (SELECT 1 FROM "groupDepartures" past
    WHERE past.group_id = ${group} AND past.left_at >= ${at}
      AND past.user_id IN (${people}))`

/** Creator, payer, participant, or (for group expenses) a group member. */
export const canViewSplitExpense = async (
  splitExpenseId: unknown,
  userId: unknown,
  ex: Executor = db
) => {
  if (!isUuid(splitExpenseId) || !isUuid(userId)) return false

  const [expense] = await ex
    .select({
      createdBy: splitExpenses.createdBy,
      paidBy: splitExpenses.paidBy,
      groupId: splitExpenses.groupId,
    })
    .from(splitExpenses)
    .where(
      and(
        eq(splitExpenses.id, splitExpenseId),
        visibleExpense(userId, sql`${splitExpenses}`)
      )
    )
  if (!expense) return false
  if (expense.createdBy === userId || expense.paidBy === userId) return true

  const participant = await ex
    .select({ id: splitExpenseParticipants.id })
    .from(splitExpenseParticipants)
    .where(
      and(
        eq(splitExpenseParticipants.splitExpenseId, splitExpenseId),
        eq(splitExpenseParticipants.userId, userId)
      )
    )
  if (participant.length > 0) return true
  if (!expense.groupId) return false
  const [active] = await ex
    .select({ id: groupMembers.id })
    .from(groupMembers)
    .where(
      and(
        eq(groupMembers.groupId, expense.groupId),
        eq(groupMembers.userId, userId)
      )
    )
  if (active) return true
  const [past] = await ex
    .select({ id: groupDepartures.groupId })
    .from(groupDepartures)
    .where(
      and(openDeparture(userId), eq(groupDepartures.groupId, expense.groupId))
    )
  return !!past
}
