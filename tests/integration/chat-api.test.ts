import assert from "node:assert/strict"
import test from "node:test"
import { eq } from "drizzle-orm"
import { testRouteApi } from "../helpers/testRouteApi"

test("chat keeps backups private and restricts paged history to its participants", async (t) => {
  const { db, schema, createUser } = await testRouteApi(t, async (app) => {
    app.use("/chat", (await import("../../src/features/chat/router")).default)
  })
  const owner = await createUser("Neha")
  const peer = await createUser("Rahul")
  const outsider = await createUser("Rishabh")
  const newcomer = await createUser("Anika")
  const path = "/chat/get-user-keys/" + owner.id
  assert.deepEqual(await peer.request("GET", path, 404), {
    error: "Key not found",
  })
  const keys = {
    publicKey: "A".repeat(44),
    privateKey: "encrypted-key-fixture",
  }
  const backup = { cipherText: "cipher-fixture", iv: "iv-fixture" }
  await owner.request("POST", "/chat/upload-key", 200, keys)
  await owner.request("POST", "/chat/upload-passphrase", 200, backup)
  await owner.request("POST", "/chat/upload-key", 400, keys)
  await owner.request("POST", "/chat/upload-key", 409, {
    ...keys,
    publicKey: "D".repeat(44),
    force: true,
  })
  await owner.request("POST", "/chat/upload-passphrase", 400, backup)
  await owner.request("POST", "/chat/upload-key", 200, {
    ...keys,
    privateKey: "replacement-private",
    force: true,
  })
  await owner.request("POST", "/chat/upload-passphrase", 200, {
    ...backup,
    iv: "replacement-iv",
    force: true,
  })
  assert.deepEqual(await owner.request("GET", path, 200), {
    publicKey: keys.publicKey,
    encryptedPrivateKey: "replacement-private",
    cipherText: backup.cipherText,
    iv: "replacement-iv",
    recoveryBackup: null,
  })
  assert.deepEqual(await peer.request("GET", path, 200), {
    publicKey: keys.publicKey,
  })
  const recovery = { version: 2, nonce: "nonce", ciphertext: "ciphertext" }
  await peer.request("POST", "/chat/recovery-backup", 200, {
    publicKey: "C".repeat(44),
    backup: recovery,
  })
  await newcomer.request("POST", "/chat/recovery-backup", 200, {
    publicKey: "B".repeat(44),
    backup: recovery,
  })
  assert.deepEqual(
    await newcomer.request("GET", "/chat/get-user-keys/" + newcomer.id, 200),
    {
      publicKey: "B".repeat(44),
      encryptedPrivateKey: "",
      cipherText: null,
      iv: null,
      recoveryBackup: recovery,
    }
  )
  await peer.request("POST", "/chat/recovery-backup", 409, {
    publicKey: keys.publicKey,
    backup: recovery,
  })
  await owner.request("POST", "/chat/recovery-backup", 200, {
    publicKey: keys.publicKey,
    backup: recovery,
  })
  assert.deepEqual(await owner.request("GET", path, 200), {
    publicKey: keys.publicKey,
    encryptedPrivateKey: "replacement-private",
    cipherText: null,
    iv: null,
    recoveryBackup: recovery,
  })
  await owner.request("POST", "/chat/upload-passphrase", 409, backup)
  await owner.request("POST", "/chat/upload-key", 409, { ...keys, force: true })

  await db.insert(schema.messages).values([
    {
      senderId: owner.id,
      receiverId: peer.id,
      message: "first",
      nonce: "first-nonce",
      sentAt: "2025-01-01 01:00:00",
    },
    {
      senderId: peer.id,
      receiverId: owner.id,
      message: "second",
      nonce: "second-nonce",
      sentAt: "2025-01-01 02:00:00",
    },
    {
      senderId: owner.id,
      receiverId: peer.id,
      message: "third",
      nonce: "third-nonce",
      sentAt: "2025-01-01 03:00:00",
    },
    {
      senderId: outsider.id,
      receiverId: owner.id,
      message: "separate",
      nonce: "separate-nonce",
      sentAt: "2025-01-01 04:00:00",
    },
  ])
  const history = "/chat/history?withUser=" + owner.id
  type History = { messages: { message: string }[]; hasMore: boolean }
  const latest = await peer.request<History>("GET", history + "&limit=2", 200)
  assert.deepEqual(
    latest.messages.map(({ message }) => message),
    ["second", "third"]
  )
  assert.equal(latest.hasMore, true)
  const older = await peer.request<History>(
    "GET",
    history + "&before=2025-01-01T02:00:00",
    200
  )
  assert.deepEqual(
    older.messages.map(({ message }) => message),
    ["first"]
  )
  assert.equal(older.hasMore, false)
  const separate = await outsider.request<History>("GET", history, 200)
  assert.deepEqual(
    separate.messages.map(({ message }) => message),
    ["separate"]
  )
  await owner.request("GET", "/chat/history", 400)

  await db.insert(schema.friends).values({
    userId: owner.id,
    friendId: newcomer.id,
    status: "accepted",
  })
  const conversations = await owner.request<{
    conversations: { friendId: string; lastMessage: string | null }[]
  }>("GET", "/chat/conversations", 200)
  assert.deepEqual(
    new Set(conversations.conversations.map((c) => c.friendId)),
    new Set([peer.id, outsider.id, newcomer.id])
  )
  assert.equal(
    conversations.conversations.find((c) => c.friendId === peer.id)
      ?.lastMessage,
    "third"
  )
  assert.equal(
    conversations.conversations.find((c) => c.friendId === newcomer.id)
      ?.lastMessage,
    null
  )
  await db
    .update(schema.userKeys)
    .set({
      recoveryBackup: {
        version: 3,
        nonce: "nonce",
        ciphertext: "cipher",
        registrationRecord: "secret",
      },
    })
    .where(eq(schema.userKeys.userId, newcomer.id))
  const ownKey = await newcomer.request<{ recoveryBackup: unknown }>(
    "GET",
    "/chat/get-user-keys/" + newcomer.id,
    200
  )
  assert.deepEqual(ownKey.recoveryBackup, { version: 3 })
  await db
    .update(schema.users)
    .set({ isPlaceholder: true })
    .where(eq(schema.users.id, newcomer.id))
  const withoutPlaceholder = await owner.request<{
    conversations: { friendId: string }[]
  }>("GET", "/chat/conversations", 200)
  assert.ok(
    !withoutPlaceholder.conversations.some((c) => c.friendId === newcomer.id)
  )

  const failedQuery = t.mock.method(db.$client, "query", () => {
    throw new Error("Database unavailable")
  })
  try {
    assert.deepEqual(await owner.request("GET", path, 500), {
      error: "Error fetching public key",
    })
    assert.deepEqual(await peer.request("GET", history, 500), {
      error: "Failed to fetch messages",
    })
    assert.deepEqual(await owner.request("GET", "/chat/conversations", 500), {
      error: "Could not load chats",
    })
    assert.deepEqual(
      await owner.request("POST", "/chat/upload-key", 500, keys),
      { error: "Failed to store public key" }
    )
    assert.deepEqual(
      await owner.request("POST", "/chat/upload-passphrase", 500, backup),
      { error: "Failed to store passphrase" }
    )
  } finally {
    failedQuery.mock.restore()
  }
})
