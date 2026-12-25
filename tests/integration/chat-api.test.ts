import assert from "node:assert/strict"
import test from "node:test"
import { testRouteApi } from "../helpers/testRouteApi"

test("chat keeps backups private and restricts paged history to its participants", async (t) => {
  const { db, schema, createUser } = await testRouteApi(t, async (app) => {
    app.use("/chat", (await import("../../src/routes/chatRouter")).default)
  })
  const owner = await createUser("Neha")
  const peer = await createUser("Rahul")
  const outsider = await createUser("Rishabh")
  const path = "/chat/get-user-keys/" + owner.id
  assert.deepEqual(await peer.request("GET", path, 404), {
    error: "Key not found",
  })
  const keys = {
    publicKey: "public-fixture",
    privateKey: "encrypted-key-fixture",
  }
  const backup = { cipherText: "cipher-fixture", iv: "iv-fixture" }
  await owner.request("POST", "/chat/upload-key", 200, keys)
  await owner.request("POST", "/chat/upload-passphrase", 200, backup)
  await owner.request("POST", "/chat/upload-key", 400, keys)
  await owner.request("POST", "/chat/upload-passphrase", 400, backup)
  await owner.request("POST", "/chat/upload-key", 200, {
    ...keys,
    publicKey: "replacement-public",
    force: true,
  })
  await owner.request("POST", "/chat/upload-passphrase", 200, {
    ...backup,
    iv: "replacement-iv",
    force: true,
  })
  assert.deepEqual(await owner.request("GET", path, 200), {
    publicKey: "replacement-public",
    encryptedPrivateKey: keys.privateKey,
    cipherText: backup.cipherText,
    iv: "replacement-iv",
  })
  assert.deepEqual(await peer.request("GET", path, 200), {
    publicKey: "replacement-public",
  })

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
