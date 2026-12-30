import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { db } from "../../db"
import { messages, userKeys } from "../../db/schema"
import { lockDirectLedger } from "../../services/directInvitations"
import { getRelations } from "../../services/peopleService"
import media from "../../services/mediaService"
import { HttpError } from "../../utils/http"
import { requireMessageInChat } from "./directMessageActions"

export type DirectMessage = {
  receiverId: string
  message: string
  nonce: string
  audio?: string
  replyToId?: number | null
}

// A 30-second AAC note at 24 kb/s is about 90 KB. Allow for container
// overhead, but bound both the socket payload and the stored object.
function decodeAttachment(audio: unknown) {
  if (typeof audio !== "string" || audio.length > 256 * 1024)
    throw new HttpError(400, "Invalid voice note")
  const bytes = Buffer.from(audio, "base64")
  if (bytes.length <= 16 || bytes.toString("base64") !== audio)
    throw new HttpError(400, "Invalid voice note")
  return bytes
}

export async function saveDirectMessage(
  senderId: string,
  { receiverId, message, nonce, audio, replyToId }: DirectMessage,
  voice: boolean
) {
  const peer = receiverId.toLowerCase()
  const unavailable = new HttpError(403, "Direct messaging is unavailable")
  let voiceKey: string | undefined
  try {
    if (voice) {
      if (message.length > 1024 || nonce.length > 64)
        throw new HttpError(400, "Invalid voice note")
      const bytes = decodeAttachment(audio)
      if ((await getRelations(senderId)).get(peer) !== "friend")
        throw unavailable
      const conversation = [senderId, peer].sort().join("_")
      voiceKey = `voice-notes/${conversation}/${randomUUID()}.encrypted`
      // Keep R2 network I/O outside the shared ledger lock.
      await media.uploadBytes(voiceKey, bytes, "application/octet-stream")
    }

    return await db.transaction(async (tx) => {
      await lockDirectLedger(tx)
      if ((await getRelations(senderId, tx)).get(peer) !== "friend")
        throw unavailable
      const [key] = await tx
        .select({ publicKey: userKeys.publicKey })
        .from(userKeys)
        .where(eq(userKeys.userId, senderId))
      if (!key) throw unavailable
      const replyTo =
        replyToId != null
          ? await requireMessageInChat(replyToId, senderId, peer, tx)
          : null
      const [row] = await tx
        .insert(messages)
        .values({
          senderId,
          receiverId: peer,
          message,
          nonce,
          voiceKey,
          replyToId,
        })
        .returning({ id: messages.id })
      return { senderPublicKey: key.publicKey, id: row.id, replyTo }
    })
  } catch (error) {
    if (voiceKey) await media.discard(voiceKey)
    throw error
  }
}
