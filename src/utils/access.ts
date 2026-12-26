import { and, eq, inArray } from "drizzle-orm"
import { db } from "../db"
import { groupMembers, groups } from "../db/schema"
import { logError } from "./error"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isUuid = (value: unknown): value is string =>
  typeof value === "string" && UUID.test(value)

// Every check fails closed: bad ids and database errors count as "no access".
const check = async (query: () => Promise<boolean>) => {
  try {
    return await query()
  } catch (error) {
    logError("Access check failed", error)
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
