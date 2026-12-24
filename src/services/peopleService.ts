import { visibleDirectEntry } from "./directInvitations"
import { inArray, sql } from "drizzle-orm"
import { db } from "../db"
import type { Executor } from "./balanceService"
import { notBlocked } from "./relationshipService"
import { users } from "../db/schema"
import MediaService from "./mediaService"

export interface Person {
  id: string
  firstName: string
  lastName: string
  name: string
  email: string
  profilePicture: string | null
  isPlaceholder: boolean
}

/** Names and photos for a set of people, keyed by id. */
export const getPeople = async (ids: Iterable<string>) => {
  const unique = [...new Set(ids)]
  if (unique.length === 0) return new Map<string, Person>()
  const rows = await db
    .select({
      id: users.id,
      firstName: users.firstName,
      lastName: users.lastName,
      name: sql<string>`TRIM(${users.firstName} || ' ' || ${users.lastName})`,
      email: users.email,
      profilePicture: users.profilePicture,
      isPlaceholder: users.isPlaceholder,
    })
    .from(users)
    .where(inArray(users.id, unique))
  const people = await Promise.all(
    rows.map(async (row) => ({
      ...row,
      profilePicture: await MediaService.photoUrl(row.profilePicture),
    }))
  )
  return new Map<string, Person>(people.map((person) => [person.id, person]))
}

export const getName = async (id: string) =>
  (await getPeople([id])).get(id)?.name || "Someone"

/**
 * People someone already knows: accepted friends, and anyone they share a group
 * or a split with.
 */
export const knownPeople = (userId: string) => sql`
  SELECT friend_id AS id FROM friends WHERE user_id = ${userId} AND status = 'accepted'
  UNION SELECT other."userId" FROM "groupMembers" mine
    JOIN "groupMembers" other ON other."groupId" = mine."groupId"
    WHERE mine."userId" = ${userId}
  UNION ${splitPartners(userId)}
`

/** Everyone in a non-group split with this person. */
export const splitPartners = (userId: string) => sql`
  SELECT other.user_id AS id FROM "splitExpenseParticipants" other
    JOIN "splitExpenses" e ON e.id = other.split_expense_id AND e.group_id IS NULL
    WHERE ${visibleDirectEntry(userId, "expense", sql`e.id`)} AND (e.paid_by = ${userId} OR EXISTS (
      SELECT 1 FROM "splitExpenseParticipants" mine
      WHERE mine.split_expense_id = e.id AND mine.user_id = ${userId}))
  UNION SELECT e.paid_by FROM "splitExpenses" e
    JOIN "splitExpenseParticipants" mine ON mine.split_expense_id = e.id
    WHERE mine.user_id = ${userId} AND e.group_id IS NULL AND ${visibleDirectEntry(userId, "expense", sql`e.id`)}
`

export type Relation = "friend" | "sent" | "received" | null

/**
 * Where someone stands with each person: friends, a request you sent, or one
 * they sent you. People with no friend row aren't in the map.
 */
export const getRelations = async (userId: string, tx: Executor = db) => {
  const { rows } = await tx.execute(sql`
    SELECT CASE WHEN user_id = ${userId} THEN friend_id ELSE user_id END AS id,
           CASE WHEN status = 'accepted' THEN 'friend'
                WHEN user_id = ${userId} THEN 'sent' ELSE 'received' END AS relation
    FROM friends
    WHERE (user_id = ${userId} OR friend_id = ${userId})
      AND status IN ('accepted', 'pending') AND ${notBlocked(userId, sql`CASE WHEN user_id=${userId} THEN friend_id ELSE user_id END`)}
  `)
  const map = new Map<string, Exclude<Relation, null>>()
  for (const row of rows as {
    id: string
    relation: "friend" | "sent" | "received"
  }[]) {
    // A friendship wins over a stray pending row in the other direction.
    if (map.get(row.id) !== "friend") map.set(row.id, row.relation)
  }
  return map
}
