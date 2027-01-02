// socket.ts
import { Server, Socket } from "socket.io"
import { db } from "./db"
import { users, groupMembers } from "./db/schema"
import { eq } from "drizzle-orm"
import { notify } from "./notifications/delivery"
import GroupChatService from "./services/groupChatService"
import { getRelations } from "./services/peopleService"
import {
  saveDirectMessage,
  type DirectMessage,
} from "./features/chat/directMessage"
import { isGroupMember, isUuid } from "./utils/access"
import { HttpError } from "./utils/http"
import { verifyAccessToken } from "./utils/jwt"
import { logError } from "./utils/error"

let io: Server
export const onlineUsers = new Map<string, string>()

export function emitDirectPin(
  a: string,
  b: string,
  pin: { messageId: number; pinnedAt: string } | null
) {
  if (!io) return
  io.to(`user:${a}`).emit("direct-pin-changed", { friendId: b, pin })
  io.to(`user:${b}`).emit("direct-pin-changed", { friendId: a, pin })
}

/**
 * True when the user has the given chat open right now ("friend:<id>" or
 * "group:<id>"). The app reports this, so a message to someone who is in the
 * app but somewhere else still gets a push.
 */
export function isViewing(userId: string, chat: string) {
  const socketId = onlineUsers.get(userId)
  if (!socketId || !io) return false
  return io.sockets.sockets.get(socketId)?.data.viewing === chat
}

export function initSocket(server: any) {
  io = new Server(server, {
    cors: {
      origin: "*",
    },
  })

  // The access token decides who a socket belongs to. Ids sent by the client in
  // later events are never trusted.
  io.use((socket, next) => {
    try {
      socket.data.userId = verifyAccessToken(
        String(socket.handshake.auth?.token ?? "")
      )
      next()
    } catch (err) {
      next(
        new Error(
          (err as Error).name === "TokenExpiredError"
            ? "TOKEN_EXPIRED"
            : "UNAUTHORIZED"
        )
      )
    }
  })

  io.on("connection", (socket: Socket) => {
    const userId: string = socket.data.userId
    onlineUsers.set(userId, socket.id)
    socket.join(`user:${userId}`)
    console.log(`👤 User ${userId} is online with socket ${socket.id}`)

    const joinGroups = async () => {
      // Auto-join all group rooms the user belongs to
      try {
        const userGroups = await db
          .select({ groupId: groupMembers.groupId })
          .from(groupMembers)
          .where(eq(groupMembers.userId, userId))

        for (const { groupId } of userGroups) {
          socket.join(`group:${groupId}`)
        }
        if (userGroups.length > 0) {
          console.log(
            `🏠 User ${userId} joined ${userGroups.length} group rooms`
          )
        }
      } catch (err) {
        logError("Failed to auto-join group rooms", err)
      }
    }
    joinGroups()

    // Which chat this socket has on screen, or null.
    socket.on("viewing", (chat: unknown) => {
      socket.data.viewing =
        typeof chat === "string" && /^(friend|group):[0-9a-f-]{36}$/i.test(chat)
          ? chat
          : null
    })

    const sendDirect =
      (voice: boolean) =>
      async (
        payload: DirectMessage,
        ack?: (result: { ok: boolean; message?: string; id?: number }) => void
      ) => {
        let replied = false
        const reply = (ok: boolean, message?: string, id?: number) => {
          if (!replied && typeof ack === "function") {
            replied = true
            ack({ ok, message, id })
          }
        }
        const senderId = userId
        const { receiverId, message, nonce } = payload ?? {}
        if (
          !isUuid(receiverId) ||
          typeof message !== "string" ||
          !message ||
          typeof nonce !== "string" ||
          !nonce
        ) {
          reply(false, "Invalid message")
          return
        }
        console.log(`📨 Encrypted message from ${senderId} to ${receiverId}`)

        try {
          const { senderPublicKey, id, replyTo } = await saveDirectMessage(
            senderId,
            payload,
            voice
          )
          reply(true, undefined, id)
          if (
            (await getRelations(senderId)).get(receiverId.toLowerCase()) !==
            "friend"
          )
            return

          const receiverSocketId = onlineUsers.get(receiverId)
          if (receiverSocketId) {
            io.to(receiverSocketId).emit("receive-message", {
              senderId,
              message,
              nonce,
              senderPublicKey,
              id,
              replyToId: payload.replyToId ?? null,
              replyTo,
            })
          }
          // Push unless the receiver is looking at this chat. Being in the
          // app on another screen still needs one.
          if (!isViewing(receiverId, `friend:${senderId}`)) {
            // Get sender name for the notification
            const senderResult = await db
              .select({
                firstName: users.firstName,
                lastName: users.lastName,
              })
              .from(users)
              .where(eq(users.id, senderId))
              .limit(1)

            const senderName =
              senderResult.length > 0
                ? `${senderResult[0].firstName} ${senderResult[0].lastName}`
                : "Someone"

            notify(
              receiverId,
              `${senderName}`,
              "Sent you a message",
              { senderId, type: "chat_message" },
              "chat_message"
            ).catch((error) =>
              logError("Chat notification enqueue failed", error)
            )
          }
        } catch (err) {
          if (err instanceof HttpError) return reply(false, err.message)
          reply(false, "Could not send the message")
          logError("❌ send-message failed", err)
        }
      }
    socket.on("send-message", sendDirect(false))
    socket.on("send-voice", sendDirect(true))

    socket.on("disconnect", () => {
      for (const [userId, sId] of onlineUsers.entries()) {
        if (sId === socket.id) {
          onlineUsers.delete(userId)
          console.log(`👋 User ${userId} disconnected`)
          break
        }
      }
    })

    // ======================================
    // Group Room Management
    // ======================================

    socket.on("join-group", async (groupId: string) => {
      if (!(await isGroupMember(groupId, userId))) return
      socket.join(`group:${groupId}`)
      console.log(`🏠 Socket ${socket.id} joined group:${groupId}`)
    })

    socket.on("leave-group", (groupId: string) => {
      socket.leave(`group:${groupId}`)
      console.log(`🚪 Socket ${socket.id} left group:${groupId}`)
    })

    // ======================================
    // Group Chat (Premium-gated for text messages)
    // ======================================

    socket.on(
      "send-group-message",
      async (payload: { groupId: string; message: string }) => {
        const senderId = userId
        const { groupId, message } = payload ?? {}
        if (!isUuid(groupId) || !message) return
        try {
          await GroupChatService.sendText(groupId, senderId, message)
        } catch (err) {
          const known = err instanceof HttpError
          if (!known) logError("send-group-message failed", err)
          socket.emit("group-message-error", {
            groupId,
            message: known ? err.message : "Failed to send message",
            statusCode: known ? err.status : 500,
          })
        }
      }
    )
  })
}

// Refresh each signed-in device without sending a user-facing notification.
export const notifyRelationshipChange = (a: string, b: string) => {
  io?.to([`user:${a}`, `user:${b}`]).emit("relationships_changed", {})
}

export const getIO = () => {
  if (!io) {
    throw new Error("Socket.io not initialized")
  }
  return io
}

export default { initSocket, getIO, onlineUsers }
