import { Request, Response } from "express"
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "crypto"
import nacl from "tweetnacl"
const decode = (s: string) => new Uint8Array(Buffer.from(s, "base64"))
const encode = (b: Uint8Array) => Buffer.from(b).toString("base64")
import { eq, sql } from "drizzle-orm"
import { ready, server } from "@serenity-kit/opaque"
import { db } from "../../db"
import { userKeys, userPassphrases } from "../../db/schema"

type PinBackup = {
  version: 3
  nonce: string
  ciphertext: string
  registrationRecord: string
}

const isPinBackup = (value: unknown): value is PinBackup => {
  const b = value as Partial<PinBackup> | null
  return (
    !!b &&
    b.version === 3 &&
    typeof b.nonce === "string" &&
    typeof b.ciphertext === "string" &&
    typeof b.registrationRecord === "string"
  )
}

const validString = (value: unknown, max = 4096): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max

function setup(): string {
  const value = process.env.CHAT_OPAQUE_SERVER_SETUP
  if (!value) throw new Error("Chat PIN recovery is not configured")
  return value
}

// The challenge is encrypted and bound to the signed-in account. It expires
// quickly and is never written to logs or a client-readable token.
function challengeKey() {
  return createHash("sha256")
    .update("trakio-chat-opaque-challenge-v1:")
    .update(setup())
    .digest()
}

function sealChallenge(userId: string, state: string) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", challengeKey(), nonce)
  const data = Buffer.concat([
    cipher.update(
      JSON.stringify({ userId, state, expires: Date.now() + 120000 })
    ),
    cipher.final(),
  ])
  return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString("base64")
}

function openChallenge(token: string, userId: string): string {
  const bytes = Buffer.from(token, "base64")
  const decipher = createDecipheriv(
    "aes-256-gcm",
    challengeKey(),
    bytes.subarray(0, 12)
  )
  decipher.setAuthTag(bytes.subarray(12, 28))
  const data = JSON.parse(
    Buffer.concat([
      decipher.update(bytes.subarray(28)),
      decipher.final(),
    ]).toString()
  )
  if (
    data.userId !== userId ||
    data.expires < Date.now() ||
    typeof data.state !== "string"
  )
    throw new Error("Invalid challenge")
  return data.state
}

export async function pinRegistration(req: Request, res: Response) {
  if (!validString(req.body?.request))
    return res.status(400).json({ error: "Invalid request" })
  try {
    await ready
    const [key] = await db
      .select({ publicKey: userKeys.publicKey })
      .from(userKeys)
      .where(eq(userKeys.userId, req.userId))
    if (
      key &&
      !validDeviceProof(
        req.userId,
        key.publicKey,
        req.body.challenge,
        req.body.proof
      )
    )
      return res
        .status(403)
        .json({ error: "Trusted device verification required" })
    const { registrationResponse } = server.createRegistrationResponse({
      serverSetup: setup(),
      userIdentifier: req.userId,
      registrationRequest: req.body.request,
    })
    return res.json({ response: registrationResponse })
  } catch {
    return res.status(503).json({ error: "Chat PIN recovery is unavailable" })
  }
}

// An authenticated account alone must not be able to replace an existing
// recovery backup. Only a device holding the matching chat key can open this.
export async function authorizePinChange(req: Request, res: Response) {
  try {
    setup()
    const [key] = await db
      .select({ publicKey: userKeys.publicKey })
      .from(userKeys)
      .where(eq(userKeys.userId, req.userId))
    if (!key) return res.status(404).json({ error: "No chat key" })
    const ephemeral = nacl.box.keyPair()
    const nonce = nacl.randomBytes(nacl.box.nonceLength)
    const proof = randomBytes(32).toString("base64")
    const ciphertext = nacl.box(
      Buffer.from(proof),
      nonce,
      decode(key.publicKey),
      ephemeral.secretKey
    )
    const challenge = sealChallenge(
      req.userId,
      JSON.stringify({ purpose: "pin-change", publicKey: key.publicKey, proof })
    )
    return res.json({
      publicKey: encode(ephemeral.publicKey),
      nonce: encode(nonce),
      ciphertext: encode(ciphertext),
      challenge,
    })
  } catch {
    return res.status(503).json({ error: "Could not verify trusted device" })
  }
}

function validDeviceProof(
  userId: string,
  publicKey: string,
  token: unknown,
  proof: unknown
) {
  if (!validString(token, 8192) || !validString(proof, 128)) return false
  try {
    const data = JSON.parse(openChallenge(token, userId))
    const actual = Buffer.from(proof)
    const expected = Buffer.from(data.proof)
    return (
      data.purpose === "pin-change" &&
      data.publicKey === publicKey &&
      actual.length === expected.length &&
      timingSafeEqual(actual, expected)
    )
  } catch {
    return false
  }
}

export async function savePinRecovery(req: Request, res: Response) {
  const { publicKey, backup } = req.body ?? {}
  if (
    !validString(publicKey, 128) ||
    !isPinBackup(backup) ||
    !validString(backup.registrationRecord) ||
    !validString(backup.nonce, 128) ||
    !validString(backup.ciphertext, 2048)
  ) {
    return res.status(400).json({ error: "Invalid backup" })
  }
  try {
    setup()
    const saved = await db.transaction(async (tx) => {
      const [key] = await tx
        .select()
        .from(userKeys)
        .where(eq(userKeys.userId, req.userId))
        .for("update")
      if (
        key &&
        (key.publicKey !== publicKey ||
          !validDeviceProof(
            req.userId,
            key.publicKey,
            req.body.challenge,
            req.body.proof
          ))
      )
        return false
      if (key) {
        await tx
          .update(userKeys)
          .set({
            recoveryBackup: backup,
            encryptedPrivateKey: "",
            pinAttempts: 0,
            pinWindowStart: null,
            updatedAt: new Date().toISOString(),
          })
          .where(eq(userKeys.userId, req.userId))
      } else {
        await tx
          .insert(userKeys)
          .values({
            userId: req.userId,
            publicKey,
            encryptedPrivateKey: "",
            recoveryBackup: backup,
          })
      }
      await tx
        .delete(userPassphrases)
        .where(eq(userPassphrases.userId, req.userId))
      return true
    })
    if (!saved)
      return res
        .status(409)
        .json({
          error: "Trusted device verification failed or chat key changed",
        })
    return res.json({ success: true })
  } catch {
    return res.status(503).json({ error: "Could not save chat recovery" })
  }
}

// Count every online guess before issuing an OPAQUE response, atomically
// across server instances. A successful login clears the counter.
export async function startPinRecovery(req: Request, res: Response) {
  if (!validString(req.body?.request))
    return res.status(400).json({ error: "Invalid request" })
  try {
    await ready
    const serverSetup = setup()
    const result = await db.execute(sql`
      UPDATE "userKeys" SET
        pin_attempts = pin_attempts + 1,
        pin_window_start = CASE WHEN pin_window_start IS NULL OR pin_window_start < now() - interval '15 minutes' THEN now() ELSE pin_window_start END
      WHERE "userId" = ${req.userId} AND pin_attempts < 10
        AND (pin_window_start IS NULL OR pin_window_start < now() - interval '15 minutes' OR pin_attempts < 5)
      RETURNING recovery_backup
    `)
    const row = result.rows[0] as { recovery_backup: unknown } | undefined
    if (!row) {
      const [key] = await db
        .select({ attempts: userKeys.pinAttempts })
        .from(userKeys)
        .where(eq(userKeys.userId, req.userId))
      return res
        .status(429)
        .json({
          error:
            key?.attempts >= 10
              ? "Recovery locked. Change your PIN from a trusted device."
              : "Too many attempts. Try again in 15 minutes.",
        })
    }
    if (!isPinBackup(row.recovery_backup))
      return res.status(404).json({ error: "No PIN backup" })
    const { loginResponse, serverLoginState } = server.startLogin({
      serverSetup,
      userIdentifier: req.userId,
      registrationRecord: row.recovery_backup.registrationRecord,
      startLoginRequest: req.body.request,
    })
    return res.json({
      response: loginResponse,
      challenge: sealChallenge(
        req.userId,
        JSON.stringify({
          purpose: "pin-login",
          state: serverLoginState,
          recordHash: createHash("sha256")
            .update(row.recovery_backup.registrationRecord)
            .digest("hex"),
        })
      ),
    })
  } catch {
    return res.status(503).json({ error: "Chat PIN recovery is unavailable" })
  }
}

export async function finishPinRecovery(req: Request, res: Response) {
  if (
    !validString(req.body?.request) ||
    !validString(req.body?.challenge, 8192)
  )
    return res.status(400).json({ error: "Invalid request" })
  try {
    await ready
    const challenge = JSON.parse(openChallenge(req.body.challenge, req.userId))
    if (challenge.purpose !== "pin-login") throw new Error("Invalid challenge")
    const [key] = await db
      .select({ backup: userKeys.recoveryBackup })
      .from(userKeys)
      .where(eq(userKeys.userId, req.userId))
    if (!isPinBackup(key?.backup))
      return res.status(404).json({ error: "No PIN backup" })
    if (
      challenge.recordHash !==
      createHash("sha256").update(key.backup.registrationRecord).digest("hex")
    )
      throw new Error("PIN changed")
    server.finishLogin({
      serverLoginState: challenge.state,
      finishLoginRequest: req.body.request,
    })
    await db
      .update(userKeys)
      .set({ pinAttempts: 0, pinWindowStart: null })
      .where(eq(userKeys.userId, req.userId))
    const { nonce, ciphertext } = key.backup
    return res.json({ backup: { version: 3, nonce, ciphertext } })
  } catch {
    return res.status(401).json({ error: "Incorrect PIN or expired attempt" })
  }
}
