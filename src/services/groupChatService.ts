import { and, desc, eq, sql } from "drizzle-orm"
import { db } from "../db"
import { groupMembers, groupMessages, groups, users } from "../db/schema"
import { sendPushNotification } from "../firebaseAdmin"
import { getIO, isViewing } from "../socket"
import { HttpError } from "../utils/http"
import { duringMembership, lockGroup } from "./groupHistory"
import { getPeople } from "./peopleService"
import { errorMessage, logError } from "../utils/error"

type Message = typeof groupMessages.$inferSelect

const withSenders = async (messages: Message[]) => {
  const people = await getPeople(messages.map((message) => message.senderId))
  return messages.map((message) => ({
    ...message,
    metadata: message.metadata ? JSON.parse(message.metadata) : null,
    senderName: people.get(message.senderId)?.name ?? "Unknown",
    senderProfilePicture: people.get(message.senderId)?.profilePicture ?? null,
  }))
}

class GroupChatService {
  /** Saves a message and shows it live to everyone in the group. */
  private async post(
    groupId: string,
    senderId: string,
    message: string,
    messageType: string,
    metadata?: Record<string, unknown>
  ) {
    const [saved] = await db.transaction(async (tx) => {
      if (messageType === "text") await lockGroup(tx, groupId, senderId)
      return tx
        .insert(groupMessages)
        .values({
          groupId,
          senderId,
          message,
          messageType,
          sentAt: sql`clock_timestamp()`,
          metadata: metadata ? JSON.stringify(metadata) : null,
        })
        .returning()
    })
    const [full] = await withSenders([saved])
    getIO().to(`group:${groupId}`).emit("receive-group-message", full)
  }

  /** A typed message. Group chat is for premium members. */
  async sendText(groupId: string, senderId: string, message: string) {
    const [user] = await db
      .select({ isPremium: users.isPremium })
      .from(users)
      .where(eq(users.id, senderId))
    if (!user?.isPremium) {
      throw new HttpError(
        403,
        "Group chat is a premium feature. Upgrade to send messages."
      )
    }
    await this.post(groupId, senderId, message, "text")
    this.notifyAway(groupId, senderId, message).catch((error) => {
      const detail = errorMessage(error)
      if (detail.includes("Cannot use a pool after calling end")) {
        console.warn(
          "📱 Group chat push skipped: database pool was already closed during shutdown"
        )
        return
      }
      logError("❌ Group chat push failed", error)
    })
  }

  /** Pushes a message to members who don't have this group's chat open. */
  private async notifyAway(groupId: string, senderId: string, message: string) {
    const [group] = await db
      .select({ name: groups.name })
      .from(groups)
      .where(eq(groups.id, groupId))
    const members = await db
      .select({ userId: groupMembers.userId })
      .from(groupMembers)
      .where(eq(groupMembers.groupId, groupId))
    const away = members
      .map((m) => m.userId)
      .filter((id) => id !== senderId && !isViewing(id, `group:${groupId}`))
    if (!group || away.length === 0) return
    const sender =
      (await getPeople([senderId])).get(senderId)?.name ?? "Someone"
    const text = message.length > 120 ? `${message.slice(0, 117)}...` : message
    await Promise.all(
      away.map((id) =>
        sendPushNotification(
          id,
          group.name,
          `${sender}: ${text}`,
          { groupId },
          "group_chat",
          { inbox: false }
        )
      )
    )
  }

  /** A note about an expense, payment or member. Never blocks the action itself. */
  async addNote(
    groupId: string,
    senderId: string,
    messageType: string,
    message: string,
    metadata?: Record<string, unknown>
  ) {
    try {
      await this.post(groupId, senderId, message, messageType, metadata)
    } catch (error) {
      logError("Group note failed", error)
    }
  }

  async getMessages(
    groupId: string,
    userId: string,
    limit: number,
    offset: number
  ) {
    const messages = await db
      .select()
      .from(groupMessages)
      .where(
        and(
          eq(groupMessages.groupId, groupId),
          duringMembership(
            userId,
            sql`${groupMessages.groupId}`,
            sql`${groupMessages.sentAt}`
          )
        )
      )
      .orderBy(desc(groupMessages.sentAt))
      .limit(limit)
      .offset(offset)
    return withSenders(messages)
  }
}

export default new GroupChatService()
