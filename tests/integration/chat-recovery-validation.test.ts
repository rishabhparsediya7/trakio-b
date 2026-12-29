import assert from "node:assert/strict"
import test from "node:test"
import { testRouteApi } from "../helpers/testRouteApi"

test("chat recovery rejects malformed backups and handles storage failures", async (t) => {
  const { db, createUser } = await testRouteApi(t, async (app) => {
    app.use("/chat", (await import("../../src/features/chat/router")).default)
  })
  const owner = await createUser("RecoveryValidation")
  const path = "/chat/recovery-backup"
  const valid = {
    publicKey: "A".repeat(44),
    backup: { version: 2, nonce: "nonce", ciphertext: "ciphertext" },
  }
  assert.deepEqual(await owner.request("POST", path, 400), {
    error: "Invalid recovery backup",
  })
  const invalid = [
    {},
    { ...valid, publicKey: 3 },
    { ...valid, publicKey: "short" },
    { ...valid, backup: { ...valid.backup, version: 1 } },
    { ...valid, backup: { ...valid.backup, nonce: 3 } },
    { ...valid, backup: { ...valid.backup, ciphertext: 3 } },
    { ...valid, backup: { ...valid.backup, nonce: "n".repeat(129) } },
    { ...valid, backup: { ...valid.backup, ciphertext: "c".repeat(2049) } },
  ]
  for (const body of invalid) {
    assert.deepEqual(await owner.request("POST", path, 400, body), {
      error: "Invalid recovery backup",
    })
  }

  const failedTransaction = t.mock.method(db, "transaction", async () => {
    throw new Error("Database unavailable")
  })
  try {
    assert.deepEqual(await owner.request("POST", path, 500, valid), {
      error: "Could not save recovery backup",
    })
  } finally {
    failedTransaction.mock.restore()
  }
  assert.deepEqual(
    await owner.request("GET", "/chat/get-user-keys/" + owner.id, 404),
    {
      error: "Key not found",
    }
  )
})
