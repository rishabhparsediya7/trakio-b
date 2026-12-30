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
    async (app) => {
      app.use("/chat", (await import("../../src/features/chat/router")).default)
    }
  )
  const { initSocket, getIO, isViewing, emitDirectPin } = await import(
    "../../src/socket"
  )
  const { signAccessToken } = await import("../../src/utils/jwt")
  assert.doesNotThrow(() => emitDirectPin("first", "second", null))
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
  const directAck = await sender
    .timeout(3000)
    .emitWithAck("send-message", payload)
  assert.equal(directAck.ok, true)
  assert.ok(Number.isInteger(directAck.id))
  assert.deepEqual(await direct, {
    id: directAck.id,
    senderId: a.id,
    message: payload.message,
    nonce: payload.nonce,
    senderPublicKey: "public-fixture",
    replyToId: null,
    replyTo: null,
  })

  const response = nextEvent(receiver, "receive-message")
  const replyAck = await sender
    .timeout(3000)
    .emitWithAck("send-message", { ...payload, replyToId: directAck.id })
  assert.equal(replyAck.ok, true)
  assert.equal(
    ((await response) as { replyToId: number; replyTo: { message: string } })
      .replyToId,
    directAck.id
  )
  const historyWithReply = await b.request<{
    messages: {
      id: number
      replyToId: number | null
      replyTo: { message: string } | null
    }[]
  }>("GET", "/chat/history?withUser=" + a.id, 200)
  const replyInHistory = historyWithReply.messages.find(
    (m) => m.id === replyAck.id
  )
  assert.equal(replyInHistory?.replyToId, directAck.id)
  assert.equal(replyInHistory?.replyTo?.message, payload.message)
  // A reply target from another conversation must never appear in history.
  const [otherChatMessage] = await db
    .insert(schema.messages)
    .values({
      senderId: stranger.id,
      receiverId: a.id,
      message: "other-chat-cipher",
      nonce: "other-chat-nonce",
    })
    .returning({ id: schema.messages.id })
  const [crossChatReply] = await db
    .insert(schema.messages)
    .values({
      senderId: a.id,
      receiverId: b.id,
      message: "reply-cipher",
      nonce: "reply-nonce",
      replyToId: otherChatMessage.id,
    })
    .returning({ id: schema.messages.id })
  const guardedHistory = await b.request<{
    messages: { id: number; replyToId: number | null; replyTo: unknown }[]
  }>("GET", "/chat/history?withUser=" + a.id, 200)
  const guardedReply = guardedHistory.messages.find(
    (message) => message.id === crossChatReply.id
  )
  assert.ok(guardedReply)
  assert.equal(guardedReply.replyToId, otherChatMessage.id)
  assert.equal(guardedReply.replyTo, null)
  assert.deepEqual(
    await outsider
      .timeout(3000)
      .emitWithAck("send-message", { ...payload, replyToId: directAck.id }),
    { ok: false, message: "Direct messaging is unavailable" }
  )
  const pinPath = "/chat/direct/" + b.id + "/pin"
  const bPinPath = "/chat/direct/" + a.id + "/pin"
  await a.request("GET", "/chat/direct/invalid/pin", 400)
  await a.request("PUT", pinPath, 400, { messageId: 0 })
  await stranger.request("PUT", "/chat/direct/" + b.id + "/pin", 403, {
    messageId: directAck.id,
  })
  await a.request("PUT", pinPath, 200, { messageId: directAck.id })
  await b.request("PUT", bPinPath, 200, { messageId: replyAck.id })
  const pinned = await a.request<{
    data: { messageId: number; target: { message: string } }
  }>("GET", pinPath, 200)
  assert.equal(pinned.data.messageId, replyAck.id)
  assert.equal(pinned.data.target.message, payload.message)
  await Promise.all([
    a.request("PUT", pinPath, 200, { messageId: directAck.id }),
    b.request("PUT", bPinPath, 200, { messageId: replyAck.id }),
  ])
  assert.equal(await db.$count(schema.directChatPins), 1)
  await a.request("PUT", pinPath, 404, { messageId: 999999 })
  await b.request("DELETE", bPinPath, 200)
  assert.equal(
    (await a.request<{ data: null }>("GET", pinPath, 200)).data,
    null
  )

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

  await t.test(
    "voice delivery keeps audio out of history and restricts playback links",
    async () => {
      const { default: media } = await import("../../src/services/mediaService")
      const uploads = t.mock.method(media, "uploadBytes", async () => {})
      const remove = t.mock.method(media, "deleteFile", async () => {})
      const sign = t.mock.method(
        media,
        "getPresignedUrl",
        async () => "https://example.invalid/audio"
      )
      const bytes = Buffer.alloc(128, 7)
      const voice = {
        ...payload,
        message: "encrypted metadata",
        audio: bytes.toString("base64"),
      }
      const send = (socket: Socket, data: object) =>
        socket.timeout(3000).emitWithAck("send-voice", data)
      assert.equal((await send(outsider, voice)).ok, false)
      assert.equal((await send(sender, { ...voice, audio: null })).ok, false)
      assert.equal(
        (await send(sender, { ...voice, message: "x".repeat(1025) })).ok,
        false
      )
      assert.equal(
        (await send(sender, { ...voice, audio: "invalid" })).ok,
        false
      )
      assert.equal(uploads.mock.callCount(), 0)
      const delivered = nextEvent(receiver, "receive-message")
      const ack = await send(sender, voice)
      assert.equal(ack.ok, true)
      assert.ok(Number.isInteger(ack.id))
      assert.deepEqual(await delivered, {
        id: ack.id,
        senderId: a.id,
        message: voice.message,
        nonce: voice.nonce,
        senderPublicKey: "public-fixture",
        replyToId: null,
        replyTo: null,
      })
      const [key, body, type] = uploads.mock.calls[0].arguments
      assert.ok(
        key?.startsWith("voice-notes/" + [a.id, b.id].sort().join("_") + "/")
      )
      assert.deepEqual(body, bytes)
      assert.equal(type, "application/octet-stream")
      const history = await b.request<{
        messages: { id: number; message: string }[]
      }>("GET", "/chat/history?withUser=" + a.id, 200)
      const saved = history.messages.find((m) => m.id === ack.id)!
      assert.equal(saved.message, voice.message)
      assert.ok(!("voiceKey" in saved) && !("audio" in saved))
      const messageCount = await db.$count(schema.messages)
      const path = "/chat/voice-notes/" + ack.id
      await a.request("GET", "/chat/voice-notes/0", 400)
      for (const user of [a, b]) {
        const link = await user.request<{ data: { url: string } }>(
          "GET",
          path,
          200
        )
        assert.equal(link.data.url, "https://example.invalid/audio")
        assert.deepEqual(sign.mock.calls.at(-1)?.arguments, [key, 120])
      }
      await stranger.request("GET", path, 404)
      await a.request("GET", "/chat/voice-notes/" + history.messages[0].id, 404)
      // A missing sender key rolls back the message after the upload.
      assert.equal(
        (await send(receiver, { ...voice, receiverId: a.id })).ok,
        false
      )
      assert.deepEqual(remove.mock.calls[0].arguments, [
        uploads.mock.calls[1].arguments[0],
      ])
      const { HttpError } = await import("../../src/utils/http")
      uploads.mock.mockImplementationOnce(async () => {
        throw new HttpError(503, "Upload failed")
      })
      assert.equal((await send(sender, voice)).ok, false)
      assert.deepEqual(remove.mock.calls[1].arguments, [
        uploads.mock.calls[2].arguments[0],
      ])
      assert.equal(await db.$count(schema.messages), messageCount)
      await db
        .insert(schema.userBlocks)
        .values({ blockerId: b.id, blockedId: a.id })
      await a.request("GET", path, 404)
      await b.request("GET", path, 404)
      assert.equal(sign.mock.callCount(), 2)
    }
  )
})
