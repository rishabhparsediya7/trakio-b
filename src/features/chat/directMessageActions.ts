import { and, eq, or } from "drizzle-orm"
import { db } from "../../db"
import { directChatPins, messages } from "../../db/schema"
import { getRelations } from "../../services/peopleService"
import { HttpError } from "../../utils/http"
type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0]

export const pair = (a: string, b: string) =>
  [a.toLowerCase(), b.toLowerCase()].sort() as [string, string]

export async function requireFriend(a: string, b: string) {
  if ((await getRelations(a)).get(b.toLowerCase()) !== "friend")
    throw new HttpError(403, "Direct messaging is unavailable")
}

export async function requireMessageInChat(
  id: number,
  a: string,
  b: string,
  tx: Executor = db
) {
  if (!Number.isSafeInteger(id) || id < 1)
    throw new HttpError(400, "Invalid message")
  const [message] = await tx
    .select({
      id: messages.id,
      senderId: messages.senderId,
      message: messages.message,
      nonce: messages.nonce,
      voiceKey: messages.voiceKey,
    })
    .from(messages)
    .where(
      and(
        eq(messages.id, id),
        or(
          and(eq(messages.senderId, a), eq(messages.receiverId, b)),
          and(eq(messages.senderId, b), eq(messages.receiverId, a))
        )
      )
    )
  if (!message) throw new HttpError(404, "Message not found")
  return {
    id: message.id,
    senderId: message.senderId,
    message: message.message,
    nonce: message.nonce,
    isVoice: !!message.voiceKey,
  }
}

export async function readPin(a: string, b: string) {
  const [firstUserId, secondUserId] = pair(a, b)
  const [row] = await db
    .select({
      messageId: directChatPins.messageId,
      pinnedAt: directChatPins.pinnedAt,
    })
    .from(directChatPins)
    .where(
      and(
        eq(directChatPins.firstUserId, firstUserId),
        eq(directChatPins.secondUserId, secondUserId)
      )
    )
  if (!row) return null
  const [target] = await db
    .select({
      id: messages.id,
      senderId: messages.senderId,
      message: messages.message,
      nonce: messages.nonce,
      voiceKey: messages.voiceKey,
    })
    .from(messages)
    .where(eq(messages.id, row.messageId))
  return target
    ? {
        ...row,
        target: {
          id: target.id,
          senderId: target.senderId,
          message: target.message,
          nonce: target.nonce,
          isVoice: !!target.voiceKey,
        },
      }
    : null
}

export async function setPin(a: string, b: string, messageId: number) {
  await requireFriend(a, b)
  const [firstUserId, secondUserId] = pair(a, b)
  return db.transaction(async (tx) => {
    await requireMessageInChat(messageId, a, b, tx)
    const [row] = await tx
      .insert(directChatPins)
      .values({ firstUserId, secondUserId, messageId, pinnedBy: a })
      .onConflictDoUpdate({
        target: [directChatPins.firstUserId, directChatPins.secondUserId],
        set: { messageId, pinnedBy: a, pinnedAt: new Date().toISOString() },
      })
      .returning({
        messageId: directChatPins.messageId,
        pinnedAt: directChatPins.pinnedAt,
      })
    return row
  })
}

export async function clearPin(a: string, b: string) {
  await requireFriend(a, b)
  const [firstUserId, secondUserId] = pair(a, b)
  await db
    .delete(directChatPins)
    .where(
      and(
        eq(directChatPins.firstUserId, firstUserId),
        eq(directChatPins.secondUserId, secondUserId)
      )
    )
}
