import assert from "node:assert/strict"
import { once } from "node:events"
import test from "node:test"
import { and, eq } from "drizzle-orm"
import { io, type Socket } from "socket.io-client"
import { testRouteApi } from "../helpers/testRouteApi"

function nextEvent<T = unknown>(client: Socket, event: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(5000)
    const received = (payload: T) => {
      signal.removeEventListener("abort", timedOut)
      resolve(payload)
    }
    const timedOut = () => {
      client.off(event, received)
      reject(new Error("Timed out waiting for " + event))
    }
    signal.addEventListener("abort", timedOut, { once: true })
    client.once(event, received)
  })
}

test("realtime chat gates access and delivers direct and group messages to members", async (t) => {
  const { db, schema, server, cleanup, createUser } = await testRouteApi(
    t,
    async () => {}
  )
  const { initSocket, getIO, isViewing } = await import("../../src/socket")
  const { signAccessToken } = await import("../../src/utils/jwt")
  initSocket(server)
  cleanup.push(() => getIO().close())
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const base = "http://127.0.0.1:" + address.port
  const a = await createUser("Neha")
  const b = await createUser("Rahul")
  const stranger = await createUser("Rishabh")
  await db
    .update(schema.users)
    .set({ isPremium: true })
    .where(eq(schema.users.id, a.id))
  await db.insert(schema.friends).values([
    { userId: a.id, friendId: b.id, status: "accepted" },
    { userId: b.id, friendId: a.id, status: "accepted" },
  ])
  await db.insert(schema.userKeys).values({
    userId: a.id,
    publicKey: "public-fixture",
    encryptedPrivateKey: "encrypted-fixture",
  })
  const [group] = await db
    .insert(schema.groups)
    .values({ name: "Trip", createdByUser: a.id })
    .returning()
  await db.insert(schema.groupMembers).values([
    { userId: a.id, groupId: group.id },
    { userId: b.id, groupId: group.id },
  ])
  const open = (token?: string) => {
    const client = io(base, {
      auth: { token },
      transports: ["websocket"],
      reconnection: false,
      autoConnect: false,
    })
    cleanup.push(async () => {
      client.close()
    })
    return client
  }
  const bad = open("invalid")
  const invalid = nextEvent<Error>(bad, "connect_error")
  bad.connect()
  assert.equal((await invalid).message, "UNAUTHORIZED")
  const expired = open(signAccessToken(a.id, -1))
  const expiredEvent = nextEvent<Error>(expired, "connect_error")
  expired.connect()
  assert.equal((await expiredEvent).message, "TOKEN_EXPIRED")

  async function join(id: string) {
    const client = open(signAccessToken(id, 120))
    const connected = nextEvent(client, "connect")
    client.connect()
    await connected
    return client
  }
  const [sender, receiver, outsider] = await Promise.all([
    join(a.id),
    join(b.id),
    join(stranger.id),
  ])
  const payload = {
    receiverId: b.id,
    message: "cipher-fixture",
    nonce: "nonce-fixture",
  }
  assert.deepEqual(
    await sender
      .timeout(3000)
      .emitWithAck("send-message", { ...payload, nonce: "" }),
    {
      ok: false,
      message: "Invalid message",
    }
  )
  assert.deepEqual(
    await outsider.timeout(3000).emitWithAck("send-message", payload),
    {
      ok: false,
      message: "Direct messaging is unavailable",
    }
  )
  const direct = nextEvent(receiver, "receive-message")
  assert.equal(
    (await sender.timeout(3000).emitWithAck("send-message", payload)).ok,
    true
  )
  assert.deepEqual(await direct, {
    senderId: a.id,
    message: payload.message,
    nonce: payload.nonce,
    senderPublicKey: "public-fixture",
  })

  // A second inbound event on the same socket confirms that the server has
  // already processed the preceding viewing update.
  receiver.emit("viewing", "friend:" + a.id)
  await receiver.timeout(3000).emitWithAck("send-message", {})
  assert.equal(isViewing(b.id, "friend:" + a.id), true)

  const failure = nextEvent<{ statusCode: number }>(
    receiver,
    "group-message-error"
  )
  receiver.emit("send-group-message", {
    groupId: group.id,
    message: "Premium only",
  })
  assert.equal((await failure).statusCode, 403)
  const denied = nextEvent<{ statusCode: number }>(
    outsider,
    "group-message-error"
  )
  await db
    .update(schema.users)
    .set({ isPremium: true })
    .where(eq(schema.users.id, stranger.id))
  outsider.emit("join-group", group.id)
  outsider.emit("send-group-message", {
    groupId: group.id,
    message: "No membership",
  })
  assert.equal((await denied).statusCode, 403)
  assert.equal(
    getIO()
      .sockets.sockets.get(outsider.id!)
      ?.rooms.has("group:" + group.id),
    false
  )

  receiver.emit("leave-group", group.id)
  await receiver.timeout(3000).emitWithAck("send-message", {})
  assert.equal(
    getIO()
      .sockets.sockets.get(receiver.id!)
      ?.rooms.has("group:" + group.id),
    false
  )
  await getIO()
    .sockets.sockets.get(receiver.id!)
    ?.join("group:" + group.id)
  const groupDelivery = nextEvent<{ senderId: string; message: string }>(
    receiver,
    "receive-group-message"
  )
  sender.emit("send-group-message", {
    groupId: group.id,
    message: "x".repeat(130),
  })
  const saved = await groupDelivery
  assert.equal(saved.senderId, a.id)
  assert.equal(saved.message, "x".repeat(130))
  assert.equal(
    await db.$count(
      schema.groupMessages,
      and(
        eq(schema.groupMessages.groupId, group.id),
        eq(schema.groupMessages.messageType, "text")
      )
    ),
    1
  )
})
