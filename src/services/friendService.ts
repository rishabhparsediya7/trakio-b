import { and, eq, or, sql } from "drizzle-orm"
import { db } from "../db"
import { friends, users } from "../db/schema"
import { sendPushNotification } from "../firebaseAdmin"
import { getIO, onlineUsers } from "../socket"
import { HttpError } from "../utils/http"
import { toRupees } from "../utils/money"
import { getPositions, sumParts } from "./balanceService"
import MediaService from "./mediaService"
import { getName, getPeople, splitPartners } from "./peopleService"

const emit = (userId: string, event: string, payload: object) => {
  const socketId = onlineUsers.get(userId)
  if (socketId) getIO().to(socketId).emit(event, payload)
}

class FriendService {
  /**
   * The people screen and the home balance: friends, invited people, and anyone
   * with an open balance, each with their balance split by group.
   */
  async list(userId: string) {
    const [positions, { rows }] = await Promise.all([
      getPositions(userId),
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
          or(eq(friends.userId, userId), eq(friends.friendId, userId))
        )
      )
    const people = await Promise.all(
      rows.map(async (row) => ({
        ...row,
        profilePicture: await MediaService.photoUrl(row.profilePicture),
      }))
    )
    return {
      received: people.filter((person) => !person.sentByYou),
      sent: people.filter((person) => person.sentByYou),
    }
  }

  async request(userId: string, friendId: string) {
    if (friendId === userId) throw new HttpError(400, "That's you")
    const [friend] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, friendId))
    if (!friend) throw new HttpError(404, "Person not found")
    const existing = await db
      .select({ id: friends.id })
      .from(friends)
      .where(
        or(
          and(eq(friends.userId, userId), eq(friends.friendId, friendId)),
          and(eq(friends.userId, friendId), eq(friends.friendId, userId))
        )
      )
    if (existing.length > 0) {
      throw new HttpError(
        400,
        "Connection request already exists or you are already friends"
      )
    }

    await db.insert(friends).values({ userId, friendId, status: "pending" })
    const name = await getName(userId)
    emit(friendId, "splink_request", { fromId: userId, fromName: name })
    await sendPushNotification(
      friendId,
      "New Friend Request",
      `${name} sent you a Splink request`,
      { senderId: userId, type: "splink_request" },
      "splink_request"
    )
  }

  async respond(
    userId: string,
    friendId: string,
    action: "accept" | "reject"
  ) {
    const request = and(
      eq(friends.userId, friendId),
      eq(friends.friendId, userId),
      eq(friends.status, "pending")
    )
    // A database trigger adds the other direction when one is accepted.
    const changed =
      action === "accept"
        ? await db
            .update(friends)
            .set({ status: "accepted" })
            .where(request)
            .returning()
        : await db.delete(friends).where(request).returning()
    if (changed.length === 0) throw new HttpError(404, "Request not found")

    const name = await getName(userId)
    emit(friendId, "splink_response", { byUserId: userId, action })
    await sendPushNotification(
      friendId,
      action === "accept" ? "Friend Request Accepted" : "Friend Request Declined",
      `${name} ${action === "accept" ? "accepted" : "declined"} your Splink request`,
      { senderId: userId, type: "splink_response", action },
      "splink_response"
    )
  }
}

export default new FriendService()
