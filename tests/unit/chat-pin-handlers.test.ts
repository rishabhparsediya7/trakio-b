import assert from "node:assert/strict"
import test, { mock } from "node:test"
import type { Request, Response } from "express"
import nacl from "tweetnacl"
import { client, ready, server } from "@serenity-kit/opaque"
import { db } from "../../src/db"
import {
  authorizePinChange,
  finishPinRecovery,
  pinRegistration,
  savePinRecovery,
  startPinRecovery,
} from "../../src/features/chat/pinRecovery"
import { saveRecoveryBackup } from "../../src/features/chat/recovery"

type Handler = (req: Request, res: Response) => unknown
async function call(handler: Handler, body?: unknown, userId = "alice") {
  let status = 200
  let data: any
  const res = {
    status(code: number) {
      status = code
      return this
    },
    json(value: unknown) {
      data = value
      return this
    },
  }
  await handler({ body, userId } as unknown as Request, res as unknown as Response)
  return { status, data }
}

test("PIN handlers validate, authorize, save and recover chat keys", async () => {
  await ready
  const previous = process.env.CHAT_OPAQUE_SERVER_SETUP
  process.env.CHAT_OPAQUE_SERVER_SETUP = server.createSetup()
  let key: any
  let rows: any[] = []
  let fail = false
  let writes = 0
  const check = () => {
    if (fail) throw new Error("database unavailable")
  }
  const where = () => {
    check()
    return Promise.resolve()
  }
  const tx = {
    select: () => ({
      from: () => ({
        where: () => {
          check()
          return Object.assign(
            Promise.resolve(
              key ? [{ ...key, backup: key.recoveryBackup }] : []
            ),
            {
              for: async () => (key ? [key] : []),
            }
          )
        },
      }),
    }),
    update: () => ({
      set: (value: any) => ({
        where: () => {
          check()
          writes++
          Object.assign(key, value)
          return Promise.resolve()
        },
      }),
    }),
    insert: () => ({
      values: (value: any) => {
        check()
        writes++
        key = { ...value }
        return Promise.resolve()
      },
    }),
    delete: () => ({ where }),
  }
  mock.method(db as any, "select", tx.select)
  mock.method(db as any, "execute", async () => {
    check()
    return { rows }
  })
  mock.method(db as any, "transaction", async (fn: any) => {
    check()
    return fn(tx)
  })
  mock.method(db as any, "update", tx.update)
  try {
    assert.equal((await call(pinRegistration)).status, 400)
    assert.equal((await call(startPinRecovery, { request: "" })).status, 400)
    assert.equal((await call(finishPinRecovery, { request: "x" })).status, 400)
    assert.equal((await call(savePinRecovery)).status, 400)
    assert.equal((await call(authorizePinChange)).status, 404)

    const password = "482731"
    const reg = client.startRegistration({ password })
    const regResponse = await call(pinRegistration, {
      request: reg.registrationRequest,
    })
    assert.equal(regResponse.status, 200)
    const registered = client.finishRegistration({
      password,
      clientRegistrationState: reg.clientRegistrationState,
      registrationResponse: regResponse.data.response,
    })
    const pair = nacl.box.keyPair()
    const publicKey = Buffer.from(pair.publicKey).toString("base64")
    const backup = {
      version: 3,
      nonce: "nonce",
      ciphertext: "cipher",
      registrationRecord: registered.registrationRecord,
    }
    assert.equal(
      (await call(savePinRecovery, { publicKey, backup })).status,
      200
    )
    assert.ok(writes)
    assert.equal(
      (await call(pinRegistration, { request: reg.registrationRequest }))
        .status,
      403
    )
    assert.equal(
      (await call(savePinRecovery, { publicKey, backup })).status,
      409
    )
    assert.equal(
      (await call(savePinRecovery, { publicKey: "different", backup })).status,
      409
    )

    const authorization = await call(authorizePinChange)
    assert.equal(authorization.status, 200)
    const auth = authorization.data
    const plaintext = nacl.box.open(
      Buffer.from(auth.ciphertext, "base64"),
      Buffer.from(auth.nonce, "base64"),
      Buffer.from(auth.publicKey, "base64"),
      pair.secretKey
    )
    assert.ok(plaintext)
    const proof = Buffer.from(plaintext).toString()
    const device = { challenge: auth.challenge, proof }
    assert.equal(
      (
        await call(pinRegistration, {
          request: reg.registrationRequest,
          ...device,
        })
      ).status,
      200
    )
    assert.equal(
      (
        await call(
          pinRegistration,
          { request: reg.registrationRequest, ...device },
          "bob"
        )
      ).status,
      403
    )
    for (const invalid of [
      { challenge: "bad", proof },
      { ...device, proof: "short" },
      { ...device, proof: "x".repeat(proof.length) },
    ]) {
      assert.equal(
        (
          await call(pinRegistration, {
            request: reg.registrationRequest,
            ...invalid,
          })
        ).status,
        403
      )
    }
    assert.equal(
      (await call(savePinRecovery, { publicKey, backup, ...device })).status,
      200
    )
    const setup = process.env.CHAT_OPAQUE_SERVER_SETUP
    delete process.env.CHAT_OPAQUE_SERVER_SETUP
    try {
      assert.equal((await call(authorizePinChange)).status, 503)
    } finally {
      process.env.CHAT_OPAQUE_SERVER_SETUP = setup
    }

    const login = client.startLogin({ password })
    assert.equal(
      (await call(startPinRecovery, { request: login.startLoginRequest }))
        .status,
      429
    )
    key.attempts = 10
    assert.match(
      (await call(startPinRecovery, { request: login.startLoginRequest })).data
        .error,
      /locked/
    )
    rows = [{ recovery_backup: null }]
    assert.equal(
      (await call(startPinRecovery, { request: login.startLoginRequest }))
        .status,
      404
    )
    rows = [{ recovery_backup: backup }]
    const started = await call(startPinRecovery, {
      request: login.startLoginRequest,
    })
    assert.equal(started.status, 200)
    const finished = client.finishLogin({
      password,
      clientLoginState: login.clientLoginState,
      loginResponse: started.data.response,
    })
    assert.ok(finished)
    const finish = {
      request: finished.finishLoginRequest,
      challenge: started.data.challenge,
    }
    assert.equal((await call(finishPinRecovery, finish, "bob")).status, 401)
    assert.equal(
      (await call(finishPinRecovery, { ...finish, challenge: auth.challenge }))
        .status,
      401
    )
    assert.equal(
      (await call(finishPinRecovery, { ...finish, request: "invalid" })).status,
      401
    )
    key.recoveryBackup = null
    key.backup = null
    // The select mock returns the selected field under its alias.
    const originalSelect = tx.select
    ;(db as any).select = () => ({
      from: () => ({ where: async () => [{ backup: null }] }),
    })
    assert.equal((await call(finishPinRecovery, finish)).status, 404)
    ;(db as any).select = () => ({
      from: () => ({
        where: async () => [
          { backup: { ...backup, registrationRecord: "changed" } },
        ],
      }),
    })
    assert.equal((await call(finishPinRecovery, finish)).status, 401)
    ;(db as any).select = () => ({
      from: () => ({ where: async () => [{ backup }] }),
    })
    const recovered = await call(finishPinRecovery, finish)
    assert.equal(recovered.status, 200)
    assert.deepEqual(recovered.data.backup, {
      version: 3,
      nonce: "nonce",
      ciphertext: "cipher",
    })
    ;(db as any).select = originalSelect

    fail = true
    assert.equal((await call(pinRegistration, { request: "x" })).status, 503)
    assert.equal((await call(authorizePinChange)).status, 503)
    assert.equal(
      (await call(savePinRecovery, { publicKey, backup })).status,
      503
    )
    assert.equal((await call(startPinRecovery, { request: "x" })).status, 503)
    assert.equal((await call(finishPinRecovery, finish)).status, 401)
  } finally {
    mock.restoreAll()
    if (previous === undefined) delete process.env.CHAT_OPAQUE_SERVER_SETUP
    else process.env.CHAT_OPAQUE_SERVER_SETUP = previous
  }
})

test("legacy backup cannot replace a PIN backup or a different key", async () => {
  let key: any
  let fail = false
  const tx = {
    select: () => ({ from: () => ({ where: async () => (key ? [key] : []) }) }),
    update: () => ({ set: () => ({ where: async () => {} }) }),
    insert: () => ({ values: async () => {} }),
    delete: () => ({ where: async () => {} }),
  }
  mock.method(db as any, "transaction", async (fn: any) => {
    if (fail) throw new Error("database unavailable")
    return fn(tx)
  })
  const publicKey = "a".repeat(44)
  const backup = { version: 2, nonce: "nonce", ciphertext: "cipher" }
  try {
    assert.equal(
      (await call(saveRecoveryBackup, { publicKey, backup })).status,
      200
    )
    key = { publicKey, recoveryBackup: { version: 2 } }
    assert.equal(
      (await call(saveRecoveryBackup, { publicKey, backup })).status,
      200
    )
    assert.equal(
      (await call(saveRecoveryBackup, { publicKey: "b".repeat(44), backup }))
        .status,
      409
    )
    key.recoveryBackup.version = 3
    assert.equal(
      (await call(saveRecoveryBackup, { publicKey, backup })).status,
      409
    )
    fail = true
    assert.equal(
      (await call(saveRecoveryBackup, { publicKey, backup })).status,
      500
    )
  } finally {
    mock.restoreAll()
  }
})
