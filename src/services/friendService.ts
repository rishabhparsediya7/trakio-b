import { and, desc, eq, isNull, or, sql } from "drizzle-orm"
import { db } from "../db"
import { friends, userBlocks, users } from "../db/schema"
import * as Relationships from "./relationshipService"
import { sendPushNotification } from "../firebaseAdmin"
import { getIO, onlineUsers, notifyRelationshipChange } from "../socket"
import { HttpError } from "../utils/http"
import {
  lockDirectLedger,
  reviewInvitation,
  decideInvitation,
} from "./directInvitations"
import { toRupees } from "../utils/money"
import { sendFriendInviteEmail } from "../utils/sendMail"
import { logError } from "../utils/error"
import { getPositions, sumParts } from "./balanceService"
import MediaService from "./mediaService"
import {
  getName,
  getPeople,
  getRelations,
  knownPeople,
  splitPartners,
} from "./peopleService"
import UsersService from "./usersService"

const APP_URL = () => process.env.APP_INVITE_URL || "https://trakio.app"

/** What a friend request turned into. */
export type RequestResult = "sent" | "invited" | "friend"

const emit = (userId: string, event: string, payload: object) => {
  const socketId = onlineUsers.get(userId)
  if (socketId) getIO().to(socketId).emit(event, payload)
}

class FriendService {
  relationship = Relationships.getRelationship
  private relationshipChanged(userId: string, friendId: string) {
    notifyRelationshipChange(userId, friendId)
  }
  async unfriend(userId: string, friendId: string) {
    await Relationships.endRelationship(userId, friendId, false)
    this.relationshipChanged(userId, friendId)
  }
  async block(userId: string, friendId: string) {
    await Relationships.endRelationship(userId, friendId, true)
    this.relationshipChanged(userId, friendId)
  }
  async unblock(userId: string, friendId: string) {
    await Relationships.unblock(userId, friendId)
    this.relationshipChanged(userId, friendId)
  }
  async blocked(userId: string) {
    const rows = await db
      .select({ id: userBlocks.blockedId, createdAt: userBlocks.createdAt })
      .from(userBlocks)
      .where(eq(userBlocks.blockerId, userId))
      .orderBy(desc(userBlocks.createdAt))
    const people = await getPeople(rows.map((r) => r.id))
    return rows.map((r) => ({
      id: r.id,
      name: people.get(r.id)?.name ?? "Deleted user",
      profilePicture: people.get(r.id)?.profilePicture ?? null,
      createdAt: r.createdAt,
    }))
  }
  /**
   * The people screen and the home balance: friends, invited people, and anyone
   * with an open balance, each with their balance split by group.
   */
  async list(userId: string) {
    const [positions, relations, { rows }, { rows: pendingInvitations }] =
      await Promise.all([
        getPositions(userId),
        getRelations(userId),
        db.execute(sql`
        SELECT person.id, bool_or(person.friend) AS "isFriend",
               m.message AS "lastMessage", m.nonce, m.sent_at AS "lastMessageTime"
        FROM (
          SELECT friend_id AS id, true AS friend FROM friends
            WHERE user_id = ${userId} AND status = 'accepted'
          UNION ALL SELECT partner.id, false FROM (${splitPartners(userId)}) partner
          UNION ALL SELECT other."userId", false FROM "groupMembers" mine
            JOIN "groupMembers" other ON other."groupId" = mine."groupId"
            JOIN users u ON u.id = other."userId" AND u."isPlaceholder"
            WHERE mine."userId" = ${userId}
          UNION ALL SELECT f.friend_id, false FROM friends f
            JOIN users u ON u.id = f.friend_id AND u."isPlaceholder"
            WHERE f.user_id = ${userId} AND f.status = 'pending'
        ) person
        LEFT JOIN LATERAL (
          SELECT message, nonce, sent_at FROM messages
          WHERE (sender_id = ${userId} AND receiver_id = person.id)
             OR (sender_id = person.id AND receiver_id = ${userId})
          ORDER BY sent_at DESC LIMIT 1
        ) m ON TRUE
        WHERE person.id <> ${userId}
        GROUP BY person.id, m.message, m.nonce, m.sent_at
      `),
        db.execute(
          sql`SELECT count(DISTINCT i.inviter_id)::int AS count FROM "provisionalEntries" i JOIN friends f ON f.user_id=i.inviter_id AND f.friend_id=i.invitee_id AND f.status='pending' WHERE i.invitee_id=${userId} AND i.status='pending'`
        ),
      ])
    const known = new Map((rows as any[]).map((row) => [row.id as string, row]))
    const people = await getPeople([...known.keys(), ...positions.keys()])

    const list = [...people.values()]
      .map((person) => {
        const parts = positions.get(person.id) ?? []
        const row = known.get(person.id)
        return {
          friendId: person.id,
          firstName: person.firstName,
          lastName: person.lastName,
          name: person.name,
          email: person.email,
          image: person.profilePicture,
          isFriend: Boolean(row?.isFriend),
          isPlaceholder: person.isPlaceholder,
          relation: relations.get(person.id) ?? null,
          balance: toRupees(sumParts(parts)),
          parts: parts.map(({ groupId, groupName, paise }) => ({
            groupId,
            groupName,
            amount: toRupees(paise),
          })),
          lastMessage: row?.lastMessage ?? null,
          nonce: row?.nonce ?? null,
          lastMessageTime: row?.lastMessageTime ?? null,
        }
      })
      .filter(
        (person) =>
          person.isFriend ||
          person.parts.length > 0 ||
          (person.isPlaceholder && person.relation === "sent")
      )
      .sort(
        (a, b) =>
          Math.abs(b.balance) - Math.abs(a.balance) ||
          a.name.localeCompare(b.name)
      )

    const total = (sign: 1 | -1) =>
      toRupees(
        list.reduce(
          (sum, { balance }) =>
            sum + Math.max(0, Math.round(sign * balance * 100)),
          0
        )
      )
    const youAreOwed = total(1)
    const youOwe = total(-1)
    return {
      summary: {
        youAreOwed,
        youOwe,
        net: toRupees(Math.round((youAreOwed - youOwe) * 100)),
      },
      people: list,
      pendingInvitations: Number(pendingInvitations[0]?.count ?? 0),
    }
  }

  /** Friend requests waiting for an answer, both ways. */
  async requests(userId: string) {
    const rows = await db
      .select({
        friendId: users.id,
        firstName: users.firstName,
        lastName: users.lastName,
        profilePicture: users.profilePicture,
        isPlaceholder: users.isPlaceholder,
        createdAt: friends.createdAt,
        status: friends.status,
        sentByYou: sql<boolean>`${friends.userId} = ${userId}`,
      })
      .from(friends)
      .innerJoin(
        users,
        sql`${users.id} = CASE WHEN ${friends.userId} = ${userId} THEN ${friends.friendId} ELSE ${friends.userId} END`
      )
      .where(
        and(
          eq(friends.status, "pending"),
          or(eq(friends.userId, userId), eq(friends.friendId, userId)),
          Relationships.notBlocked(userId, sql`${users.id}`)
        )
      )
      .orderBy(sql`${friends.createdAt} DESC`)
    const people = await Promise.all(
      rows.map(async (row) => ({
        ...row,
        profilePicture: await MediaService.photoUrl(row.profilePicture),
        review: row.sentByYou
          ? null
          : await reviewInvitation(db, userId, row.friendId),
      }))
    )
    return {
      received: people.filter((person) => !person.sentByYou),
      sent: people.filter((person) => person.sentByYou),
    }
  }

  /**
   * Asks someone to be friends. It never fails on a repeat: if they already
   * asked you it accepts, and for someone not on Trakio it emails the invite
   * (again), so the same button can resend it.
   */
  async request(userId: string, friendId: string): Promise<RequestResult> {
    if (friendId.toLowerCase() === userId.toLowerCase())
      throw new HttpError(400, "That's you")
    const { friend, relation } = await db.transaction(async (tx) => {
      await lockDirectLedger(tx)
      await Relationships.requireAvailable(tx, userId, friendId)
      const [friend] = await tx
        .select({
          id: users.id,
          email: users.email,
          isPlaceholder: users.isPlaceholder,
        })
        .from(users)
        .where(and(eq(users.id, friendId), isNull(users.deletedAt)))
      if (!friend) throw new HttpError(404, "Person not found")

      const relation = (await getRelations(userId, tx)).get(
        friendId.toLowerCase()
      )
      if (!relation)
        await tx
          .insert(friends)
          .values({ userId, friendId, status: "pending" })
          .onConflictDoNothing()
      return { friend, relation }
    })
    if (relation === "friend") return "friend"
    if (relation === "received") {
      await this.respond(userId, friendId, "accept")
      return "friend"
    }
    await Relationships.requireAvailable(db, userId, friendId)

    const name = await getName(userId)
    if (friend.isPlaceholder) {
      // Mail can be slow or down; the invite still stands without it.
      sendFriendInviteEmail({
        email: friend.email,
        inviterName: name,
        appUrl: APP_URL(),
      }).catch((error) => logError("Friend invite email failed", error))
      return "invited"
    }
    if (relation === "sent") return "sent"
    emit(friendId, "splink_request", { fromId: userId, fromName: name })
    await sendPushNotification(
      friendId,
      "New friend request",
      `${name} wants to be friends on Trakio`,
      { senderId: userId, type: "splink_request" },
      "splink_request"
    )
    return "sent"
  }

  /** Adds someone by email: a friend request, or an invite if they aren't on Trakio. */
  async invite(userId: string, params: { email: string; name?: string }) {
    const person = await UsersService.resolveContact(userId, params)
    const result = await this.request(userId, person.id)
    return { person, result }
  }

  /** Takes back a request you sent, or an invite you sent by email. */
  async cancel(userId: string, friendId: string) {
    const removed = await db.transaction(async (tx) => {
      await lockDirectLedger(tx)
      const changed = await tx
        .delete(friends)
        .where(
          and(
            eq(friends.userId, userId),
            eq(friends.friendId, friendId),
            eq(friends.status, "pending")
          )
        )
        .returning()
      if (changed.length) await decideInvitation(tx, friendId, userId, false)
      return changed
    })
    if (removed.length === 0) throw new HttpError(404, "Request not found")
  }

  /**
   * People to add: anyone you share a group or split with, or who asked you,
   * who isn't a friend yet. Each comes with the groups you share.
   */
  async suggestions(userId: string) {
    const [relations, { rows }] = await Promise.all([
      getRelations(userId),
      db.execute(sql`
        SELECT known.id, string_agg(DISTINCT g.name, ', ') AS groups
        FROM (${knownPeople(userId)}
          UNION SELECT user_id FROM friends
            WHERE friend_id = ${userId} AND status = 'pending') known
        LEFT JOIN "groupMembers" theirs ON theirs."userId" = known.id
        LEFT JOIN "groupMembers" mine
          ON mine."groupId" = theirs."groupId" AND mine."userId" = ${userId}
        LEFT JOIN groups g ON g.id = mine."groupId"
        WHERE known.id <> ${userId} AND ${Relationships.notBlocked(userId, sql`known.id`)}
        GROUP BY known.id
      `),
    ])
    const shared = new Map(
      (rows as { id: string; groups: string | null }[]).map((row) => [
        row.id,
        row.groups,
      ])
    )
    const ids = [...shared.keys()].filter(
      (id) => relations.get(id) !== "friend"
    )
    const people = await getPeople(ids)
    const order = { received: 0, none: 1, sent: 2, friend: 3 }
    return [...people.values()]
      .map((person) => ({
        id: person.id,
        name: person.name,
        firstName: person.firstName,
        lastName: person.lastName,
        profilePicture: person.profilePicture,
        isPlaceholder: person.isPlaceholder,
        relation: relations.get(person.id) ?? null,
        groups: shared.get(person.id) ?? null,
      }))
      .sort(
        (a, b) =>
          order[a.relation ?? "none"] - order[b.relation ?? "none"] ||
          a.name.localeCompare(b.name)
      )
  }

  async respond(
    userId: string,
    friendId: string,
    action: "accept" | "reject",
    reviewToken?: string
  ) {
    const request = and(
      eq(friends.userId, friendId),
      eq(friends.friendId, userId),
      eq(friends.status, "pending")
    )
    // A database trigger adds the other direction when one is accepted.
    const changed = await db.transaction(async (tx) => {
      await lockDirectLedger(tx)
      await Relationships.requireAvailable(tx, userId, friendId)
      const result =
        action === "accept"
          ? await tx
              .update(friends)
              .set({ status: "accepted" })
              .where(request)
              .returning()
          : await tx.delete(friends).where(request).returning()
      if (result.length)
        await decideInvitation(
          tx,
          userId,
          friendId,
          action === "accept",
          reviewToken
        )
      if (result.length && action === "accept")
        await Relationships.reopenFriendship(tx, userId, friendId)
      return result
    })
    if (changed.length === 0) throw new HttpError(404, "Request not found")

    this.relationshipChanged(userId, friendId)
    if (await Relationships.hasBlock(db, userId, friendId)) return
    emit(friendId, "splink_response", { byUserId: userId, action })
    // "Not now" stays quiet: nobody gets told they were turned down.
    if (action === "reject") return
    const name = await getName(userId)
    await sendPushNotification(
      friendId,
      "Friend request accepted",
      `You and ${name} are friends now`,
      { senderId: userId, type: "splink_response", action },
      "splink_response"
    )
  }
}

export default new FriendService()
