import { and, desc, eq, gt, ne, or, sql } from "drizzle-orm"
import { db } from "../db"
import { activityLogs, groupMembers, users } from "../db/schema"
import { sendPushNotification } from "../firebaseAdmin"
import { duringMembership } from "./groupHistory"
import { visibleDirectEntry } from "./directInvitations"
import { getPeople } from "./peopleService"
import { logError } from "../utils/error"

interface Activity {
  userId: string // who did it
  action: string // expense_created, expense_updated, expense_deleted, settlement_created, settlement_deleted, group_created, member_added, member_removed
  description: string
  groupId?: string | null // group entries are shown to every member
  audience?: string[] // who else sees an entry that has no group
  targetUserId?: string | null
  splitExpenseId?: string | null
  metadata?: Record<string, unknown>
  push?: {
    to: string[]
    title: string
    body: string
    type: string
    data?: Record<string, string>
  }
}

const visibleTo = (userId: string) =>
  or(
    and(
      sql`${activityLogs.groupId} IS NULL`,
      visibleDirectEntry(
        userId,
        "expense",
        sql`COALESCE(${activityLogs.metadata}::jsonb->>'expenseId',${activityLogs.splitExpenseId}::text)`
      ),
      visibleDirectEntry(
        userId,
        "payment",
        sql`${activityLogs.metadata}::jsonb->>'batchId'`
      ),
      or(
        eq(activityLogs.userId, userId),
        eq(activityLogs.targetUserId, userId),
        sql`${activityLogs.audience} @> ARRAY[${userId}]::uuid[]`
      )
    ),
    and(
      duringMembership(
        userId,
        sql`${activityLogs.groupId}`,
        sql`${activityLogs.createdAt}`
      ),
      sql`${activityLogs.groupId} IN (
      SELECT ${groupMembers.groupId} FROM ${groupMembers} WHERE ${groupMembers.userId} = ${userId}
    )`
    )
  )

class ActivityService {
  /** Records what happened. A failure here never undoes the action itself. */
  async log({ push, audience, metadata, ...entry }: Activity) {
    try {
      await db.insert(activityLogs).values({
        ...entry,
        audience: entry.groupId ? [] : [...new Set(audience ?? [])],
        metadata: metadata ? JSON.stringify(metadata) : null,
      })
    } catch (error) {
      logError("Activity log failed", error)
    }
    if (!push) return
    const recipients = new Set(push.to.filter((id) => id !== entry.userId))
    await Promise.all(
      [...recipients].map((id) =>
        sendPushNotification(id, push.title, push.body, push.data, push.type, {
          inbox: false,
        })
      )
    )
  }

  /** Everything a person can see, newest first, optionally for one group. */
  async getFeed(
    userId: string,
    {
      groupId,
      limit,
      offset,
    }: { groupId?: string; limit: number; offset: number }
  ) {
    const [seen] = await db
      .select({ at: users.activitySeenAt })
      .from(users)
      .where(eq(users.id, userId))
    const rows = await db
      .select({
        id: activityLogs.id,
        userId: activityLogs.userId,
        groupId: activityLogs.groupId,
        groupName: sql<
          string | null
        >`(SELECT name FROM groups WHERE id = ${activityLogs.groupId})`,
        splitExpenseId: activityLogs.splitExpenseId,
        action: activityLogs.action,
        description: activityLogs.description,
        metadata: activityLogs.metadata,
        createdAt: activityLogs.createdAt,
        isRead: sql<boolean>`${activityLogs.userId} = ${userId}
          OR ${activityLogs.createdAt} <= COALESCE(${seen?.at ?? null}::timestamptz, '-infinity')`,
      })
      .from(activityLogs)
      .where(
        and(
          visibleTo(userId),
          groupId ? eq(activityLogs.groupId, groupId) : undefined
        )
      )
      .orderBy(desc(activityLogs.createdAt), desc(activityLogs.id))
      .limit(limit)
      .offset(offset)
    const people = await getPeople(rows.map((row) => row.userId))
    return rows.map((row) => {
      const metadata = row.metadata ? JSON.parse(row.metadata) : null
      // Keep earlier links stable if the expense is later deleted. In
      // particular, a removed viewer must not see their feed change.
      if (metadata?.expenseId && row.action !== "expense_deleted")
        row.splitExpenseId = metadata.expenseId
      const removed = metadata?.removed?.includes(userId)
      // The outgoing participant sees only the prior title and their removal.
      if (removed)
        return {
          ...row,
          action: "expense_removed",
          description: "Removed from " + metadata.previousDescription,
          metadata: {
            expenseId: metadata.expenseId,
            description: metadata.previousDescription,
          },
          actorName: people.get(row.userId)?.name ?? "Someone",
          actorPhoto: people.get(row.userId)?.profilePicture ?? null,
        }
      if (metadata?.removed) {
        delete metadata.removed
        delete metadata.previousDescription
      }
      return {
        ...row,
        metadata,
        actorName: people.get(row.userId)?.name ?? "Someone",
        actorPhoto: people.get(row.userId)?.profilePicture ?? null,
      }
    })
  }

  async getUnreadCount(userId: string) {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(activityLogs)
      .innerJoin(users, eq(users.id, userId))
      .where(
        and(
          visibleTo(userId),
          ne(activityLogs.userId, userId),
          or(
            sql`${users.activitySeenAt} IS NULL`,
            gt(activityLogs.createdAt, users.activitySeenAt)
          )
        )
      )
    return { count: row?.count ?? 0 }
  }

  async markSeen(userId: string) {
    await db
      .update(users)
      .set({ activitySeenAt: sql`now()` })
      .where(eq(users.id, userId))
  }
}

export default new ActivityService()
