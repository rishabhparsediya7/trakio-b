import { and, eq, sql, SQL } from "drizzle-orm"
import { db } from "../db"
import { friends, friendshipEnds, userBlocks, users } from "../db/schema"
import { HttpError } from "../utils/http"
import { toRupees } from "../utils/money"
import { getPositions, sumParts, type Executor } from "./balanceService"
import { decideInvitation, lockDirectLedger } from "./directInvitations"

const pair = (a: string, b: string) => [a.toLowerCase(), b.toLowerCase()].sort()
const endKey = (a: string, b: string) => {
  const [firstId, secondId] = pair(a, b)
  return { firstId, secondId }
}

export const notBlocked = (userId: string, other: SQL) => sql`NOT EXISTS(
  SELECT 1 FROM "userBlocks" b
  WHERE (b.blocker_id=${userId} AND b.blocked_id=${other})
     OR (b.blocked_id=${userId} AND b.blocker_id=${other})
)`

export async function hasBlock(tx: Executor, a: string, b: string) {
  const { rows } = await tx.execute(
    sql`SELECT NOT (${notBlocked(a, sql`${b}::uuid`)}) AS blocked`
  )
  return rows[0].blocked === true
}

export async function requireAvailable(tx: Executor, a: string, b: string) {
  if (await hasBlock(tx, a, b)) throw new HttpError(404, "Person unavailable")
}

/** Active membership only. Departure snapshots never count as shared groups. */
async function eligibility(tx: Executor, userId: string, friendId: string) {
  if (userId.toLowerCase() === friendId.toLowerCase())
    throw new HttpError(400, "That's you")
  const [person] = await tx
    .select({ id: users.id, isPlaceholder: users.isPlaceholder })
    .from(users)
    .where(and(eq(users.id, friendId), sql`${users.deletedAt} IS NULL`))
  if (!person) throw new HttpError(404, "Person not found")
  const { rows: groupRows } = await tx.execute(sql`
    SELECT g.id,g.name FROM groups g
    JOIN "groupMembers" a ON a."groupId"=g.id AND a."userId"=${userId}
    JOIN "groupMembers" b ON b."groupId"=g.id AND b."userId"=${friendId}
    ORDER BY g.name,g.id`)
  const parts =
    (await getPositions(userId, tx)).get(friendId.toLowerCase()) ?? []
  const balance = sumParts(parts)
  // An unaccepted provisional balance can exist only on the inviter's side.
  // It must be resolved through the existing cancel/decline flow first.
  const theirBalance = sumParts(
    (await getPositions(friendId, tx)).get(userId.toLowerCase())
  )
  const { rows: relationships } = await tx.execute(sql`
    SELECT EXISTS(SELECT 1 FROM friends WHERE user_id=${userId} AND friend_id=${friendId} AND status='accepted') AS friend,
      EXISTS(SELECT 1 FROM "userBlocks" WHERE blocker_id=${userId} AND blocked_id=${friendId}) AS "blockedByMe",
      EXISTS(SELECT 1 FROM friends WHERE user_id=${userId} AND friend_id=${friendId} AND status='pending') AS sent,
      EXISTS(SELECT 1 FROM friends WHERE user_id=${friendId} AND friend_id=${userId} AND status='pending') AS received,
      ${notBlocked(userId, sql`${friendId}::uuid`)} AS available`)
  const state = relationships[0]
  const hasOutstandingBalance = balance !== 0 || theirBalance !== 0
  const eligible = !hasOutstandingBalance && groupRows.length === 0
  return {
    friendId: person.id,
    isPlaceholder: person.isPlaceholder,
    isFriend: state.friend === true,
    blockedByMe: state.blockedByMe === true,
    available: state.available === true,
    relation:
      state.available === true
        ? state.friend === true
          ? "friend"
          : state.sent === true
            ? "sent"
            : state.received === true
              ? "received"
              : null
        : null,
    balance: toRupees(balance),
    parts: parts.map(({ groupId, groupName, paise }) => ({
      groupId,
      groupName,
      amount: toRupees(paise),
    })),
    hasOutstandingBalance,
    groups: groupRows as { id: string; name: string }[],
    canUnfriend: eligible && state.friend === true,
    canBlock: eligible && state.blockedByMe !== true,
  }
}

export const getRelationship = (userId: string, friendId: string) =>
  db.transaction((tx) => eligibility(tx, userId, friendId), {
    isolationLevel: "repeatable read",
    accessMode: "read only",
  })

export async function endRelationship(
  userId: string,
  friendId: string,
  block: boolean
) {
  return db.transaction(async (tx) => {
    await lockDirectLedger(tx)
    const status = await eligibility(tx, userId, friendId)
    if (status.hasOutstandingBalance || status.groups.length)
      throw new HttpError(
        409,
        status.hasOutstandingBalance && status.groups.length
          ? "Settle your overall balance and leave all common active groups first"
          : status.hasOutstandingBalance
            ? "Settle your overall balance first"
            : "Leave all common active groups first"
      )
    if (!block && !status.isFriend)
      throw new HttpError(404, "Friendship not found")
    if (block && status.blockedByMe) return
    const key = endKey(userId, friendId)
    await tx.insert(friendshipEnds).values(key).onConflictDoNothing()
    await tx.delete(friends)
      .where(sql`(${friends.userId}=${userId} AND ${friends.friendId}=${friendId})
      OR (${friends.userId}=${friendId} AND ${friends.friendId}=${userId})`)
    if (block) {
      await decideInvitation(tx, userId, friendId, false)
      await decideInvitation(tx, friendId, userId, false)
      await tx
        .insert(userBlocks)
        .values({ blockerId: userId, blockedId: friendId })
        .onConflictDoNothing()
    }
  })
}

export async function unblock(userId: string, friendId: string) {
  await db.transaction(async (tx) => {
    await lockDirectLedger(tx)
    await tx
      .delete(userBlocks)
      .where(
        and(
          eq(userBlocks.blockerId, userId),
          eq(userBlocks.blockedId, friendId)
        )
      )
  })
}

export async function reopenFriendship(tx: Executor, a: string, b: string) {
  const key = endKey(a, b)
  await tx
    .delete(friendshipEnds)
    .where(
      and(
        eq(friendshipEnds.firstId, key.firstId),
        eq(friendshipEnds.secondId, key.secondId)
      )
    )
}

const idList = (ids: string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`,`
  )

/** Called with the same ledger lock as ending a relationship. */
export async function requireCompatibleRoster(tx: Executor, ids: string[]) {
  const unique = [...new Set(ids)]
  if (unique.length < 2) return
  const list = idList(unique)
  const { rows } = await tx.execute(sql`
    SELECT 1 FROM "friendshipEnds" WHERE first_id IN (${list}) AND second_id IN (${list})
    UNION ALL
    SELECT 1 FROM "userBlocks" WHERE blocker_id IN (${list}) AND blocked_id IN (${list})
    LIMIT 1`)
  if (rows.length)
    throw new HttpError(409, "Some people cannot join this group together")
}

/** Even a third-party payer must not introduce a new shared direct record
 * between people who deliberately ended their relationship. Existing history remains accessible. */
export async function requireNoNewClosedPair(
  tx: Executor,
  ids: string[],
  previousIds: string[] = []
) {
  const unique = [...new Set(ids)]
  if (unique.length < 2) return
  const list = idList(unique)
  const { rows } =
    await tx.execute(sql`SELECT first_id AS "a",second_id AS "b" FROM "friendshipEnds"
    WHERE first_id IN (${list}) AND second_id IN (${list})
    UNION SELECT blocker_id,blocked_id FROM "userBlocks" WHERE blocker_id IN (${list}) AND blocked_id IN (${list})`)
  if (
    rows.some(
      (r) =>
        !previousIds.includes(r.a as string) ||
        !previousIds.includes(r.b as string)
    )
  )
    throw new HttpError(
      403,
      "Some people cannot be included in this direct split"
    )
}

/** Validate the resulting ledger before committing an edit or payment undo.
 * Existing legacy non-friends without an ended relationship are unaffected. */
export async function requireClosedBalances(tx: Executor, ids: string[]) {
  const unique = [...new Set(ids)]
  if (unique.length < 2) return
  const list = idList(unique)
  const { rows } =
    await tx.execute(sql`SELECT first_id AS "a",second_id AS "b" FROM "friendshipEnds"
    WHERE first_id IN (${list}) AND second_id IN (${list})`)
  for (const row of rows) {
    const a = row.a as string,
      b = row.b as string
    if (
      sumParts((await getPositions(a, tx)).get(b)) ||
      sumParts((await getPositions(b, tx)).get(a))
    )
      throw new HttpError(
        409,
        "This change would reopen a settled balance with a former friend"
      )
  }
}
