import { Request, Response } from "express"
import { sql } from "drizzle-orm"
import { db } from "../../db"
import { getPeople } from "../../services/peopleService"
import { notBlocked } from "../../services/relationshipService"

type ConversationRow = {
  id: string
  message: string | null
  nonce: string | null
  sent_at: string | null
  sender_id: string | null
}

// Include previous conversations even if the friendship has ended. Blocked
// accounts are excluded. Message contents remain encrypted on the server.
export async function getConversations(req: Request, res: Response) {
  try {
    const { rows } = await db.execute(sql`
      SELECT p.id, m.message, m.nonce, m.sent_at, m.sender_id
      FROM (
        SELECT friend_id AS id FROM friends WHERE user_id = ${req.userId} AND status = 'accepted'
        UNION
        SELECT CASE WHEN sender_id = ${req.userId} THEN receiver_id ELSE sender_id END AS id
        FROM messages WHERE sender_id = ${req.userId} OR receiver_id = ${req.userId}
      ) p
      LEFT JOIN LATERAL (
        SELECT message, nonce, sent_at, sender_id FROM messages
        WHERE (sender_id = ${req.userId} AND receiver_id = p.id)
           OR (sender_id = p.id AND receiver_id = ${req.userId})
        ORDER BY sent_at DESC, id DESC LIMIT 1
      ) m ON TRUE
      WHERE p.id <> ${req.userId} AND ${notBlocked(req.userId, sql`p.id`)}
      ORDER BY m.sent_at DESC NULLS LAST
    `)
    const entries = rows as ConversationRow[]
    const people = await getPeople(entries.map((row) => row.id))
    return res.json({
      conversations: entries.flatMap((row) => {
        const person = people.get(row.id)
        if (!person || person.isPlaceholder) return []
        return [
          {
            friendId: row.id,
            name: person.name,
            image: person.profilePicture,
            lastMessage: row.message,
            nonce: row.nonce,
            lastMessageTime: row.sent_at,
            lastSenderId: row.sender_id,
          },
        ]
      }),
    })
  } catch {
    return res.status(500).json({ error: "Could not load chats" })
  }
}
