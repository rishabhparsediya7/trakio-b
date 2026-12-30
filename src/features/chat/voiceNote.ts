import { and, eq, or, sql } from "drizzle-orm"
import { db } from "../../db"
import { messages } from "../../db/schema"
import media from "../../services/mediaService"
import { notBlocked } from "../../services/relationshipService"
import { handle, HttpError } from "../../utils/http"

// As with chat history, former friends keep their messages. Blocked accounts
// cannot request new download links. Never accept an object key from a client.
export const voiceNoteLink = handle(async (req, res) => {
  const id = Number(req.params.id)
  if (!Number.isInteger(id) || id < 1 || id > 2147483647)
    throw new HttpError(400, "Invalid message")
  const user = req.userId
  const [note] = await db
    .select({ key: messages.voiceKey })
    .from(messages)
    .where(
      and(
        eq(messages.id, id),
        or(
          and(
            eq(messages.senderId, user),
            notBlocked(user, sql`${messages.receiverId}`)
          ),
          and(
            eq(messages.receiverId, user),
            notBlocked(user, sql`${messages.senderId}`)
          )
        )
      )
    )
  if (!note?.key) throw new HttpError(404, "Voice note not found")
  res.set("Cache-Control", "private, no-store")
  return { url: await media.getPresignedUrl(note.key, 120) }
})
