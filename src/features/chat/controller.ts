import { Request, Response } from "express"
import { db } from "../../db"
import { messages, userKeys, userPassphrases } from "../../db/schema"
import { and, desc, eq, inArray, or, sql } from "drizzle-orm"
import { logError } from "../../utils/error"

export const uploadKeys = async (req: Request, res: Response) => {
  const userId = req.userId
  const { publicKey, privateKey, force } = req.body
  try {
    const [existing] = await db
      .select()
      .from(userKeys)
      .where(eq(userKeys.userId, userId))
      .limit(1)
    if (existing?.recoveryBackup)
      return res.status(409).json({ error: "Chat recovery backup is active" })
    if (existing && force && existing.publicKey !== publicKey)
      return res
        .status(409)
        .json({ error: "Chat key rotation requires a new protocol" })
    if (existing && !force) {
      return res
        .status(400)
        .json({ error: "Keys already exist. Use force=true to overwrite." })
    }

    await db
      .insert(userKeys)
      .values({
        userId,
        publicKey,
        encryptedPrivateKey: privateKey,
      })
      .onConflictDoUpdate({
        target: [userKeys.userId],
        set: {
          publicKey,
          encryptedPrivateKey: privateKey,
          updatedAt: new Date().toISOString(),
        },
      })
    res.send({ success: true })
  } catch (err) {
    logError("Upload keys failed", err)
    res.status(500).json({ error: "Failed to store public key" })
  }
}

export const getUserKeys = async (req: Request, res: Response) => {
  const { userId } = req.params
  try {
    const result = await db
      .select({
        publicKey: userKeys.publicKey,
        encryptedPrivateKey: userKeys.encryptedPrivateKey,
        cipherText: userPassphrases.cipherText,
        iv: userPassphrases.iv,
        recoveryBackup: userKeys.recoveryBackup,
      })
      .from(userKeys)
      .leftJoin(userPassphrases, eq(userKeys.userId, userPassphrases.userId))
      .where(eq(userKeys.userId, userId))
      .limit(1)

    if (result.length === 0)
      return res.status(404).json({ error: "Key not found" })

    // Other people only ever need the public key. The encrypted private key and
    // passphrase are the owner's backup and must not leave their account.
    if (userId !== req.userId) {
      return res.status(200).send({ publicKey: result[0].publicKey })
    }

    res.status(200).send({
      publicKey: result[0].publicKey,
      encryptedPrivateKey: result[0].encryptedPrivateKey,
      cipherText: result[0].cipherText,
      iv: result[0].iv,
      recoveryBackup:
        (result[0].recoveryBackup as any)?.version === 3
          ? { version: 3 }
          : result[0].recoveryBackup,
    })
  } catch (err) {
    logError("Get user keys failed", err)
    res.status(500).json({ error: "Error fetching public key" })
  }
}

export const getHistory = async (req: Request, res: Response) => {
  const userId = req.userId
  const { withUser, limit, before } = req.query
  if (!withUser) {
    return res.status(400).json({ error: "With User is required" })
  }

  const messageLimit = Math.min(Number(limit) || 50, 100)

  try {
    const whereClause = and(
      or(
        and(
          eq(messages.senderId, userId),
          eq(messages.receiverId, withUser as string)
        ),
        and(
          eq(messages.senderId, withUser as string),
          eq(messages.receiverId, userId)
        )
      ),
      before ? sql`${messages.sentAt} < ${before}` : undefined
    )

    const msgs = await db
      .select({
        id: messages.id,
        senderId: messages.senderId,
        receiverId: messages.receiverId,
        message: messages.message,
        nonce: messages.nonce,
        replyToId: messages.replyToId,
        sentAt: messages.sentAt,
      })
      .from(messages)
      .where(whereClause)
      .orderBy(desc(messages.sentAt))
      .limit(messageLimit + 1)

    // Check if there are more messages beyond the limit
    const hasMore = msgs.length > messageLimit
    const resultMessages = msgs.slice(0, messageLimit).reverse() // Reverse to get chronological order

    const replyIds = [
      ...new Set(
        resultMessages.flatMap((m) => (m.replyToId ? [m.replyToId] : []))
      ),
    ]
    const targets = replyIds.length
      ? await db
          .select({
            id: messages.id,
            senderId: messages.senderId,
            message: messages.message,
            nonce: messages.nonce,
            sentAt: messages.sentAt,
            voiceKey: messages.voiceKey,
          })
          .from(messages)
          .where(
            and(
              inArray(messages.id, replyIds),
              or(
                and(
                  eq(messages.senderId, userId),
                  eq(messages.receiverId, withUser as string)
                ),
                and(
                  eq(messages.senderId, withUser as string),
                  eq(messages.receiverId, userId)
                )
              )
            )
          )
      : []
    const byId = new Map(
      targets.map(({ voiceKey, ...target }) => [
        target.id,
        { ...target, isVoice: !!voiceKey },
      ])
    )

    res.send({
      messages: resultMessages.map((m) => ({
        ...m,
        replyTo: m.replyToId ? (byId.get(m.replyToId) ?? null) : null,
      })),
      hasMore,
    })
  } catch (err) {
    logError("Error fetching history", err)
    res.status(500).json({ error: "Failed to fetch messages" })
  }
}

export const uploadPassphrase = async (req: Request, res: Response) => {
  const userId = req.userId
  const { cipherText, iv, force } = req.body
  try {
    const [key] = await db
      .select({ recoveryBackup: userKeys.recoveryBackup })
      .from(userKeys)
      .where(eq(userKeys.userId, userId))
    if (key?.recoveryBackup)
      return res.status(409).json({ error: "Chat recovery backup is active" })
    // Check if passphrase already exists
    if (!force) {
      const existing = await db
        .select()
        .from(userPassphrases)
        .where(eq(userPassphrases.userId, userId))
        .limit(1)

      if (existing.length > 0) {
        return res.status(400).json({
          error: "Passphrase already exists. Use force=true to overwrite.",
        })
      }
    }

    await db
      .insert(userPassphrases)
      .values({
        userId,
        cipherText,
        iv,
      })
      .onConflictDoUpdate({
        target: [userPassphrases.userId],
        set: { cipherText, iv, updatedAt: new Date().toISOString() },
      })
    res.status(200).json({ success: true })
  } catch (err) {
    logError("Upload passphrase failed", err)
    res.status(500).json({ error: "Failed to store passphrase" })
  }
}
