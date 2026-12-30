import { Request, Response } from "express"
import { eq } from "drizzle-orm"
import { db } from "../../db"
import { userKeys, userPassphrases } from "../../db/schema"
import { logError } from "../../utils/error"

/** Replaces the legacy, server-recoverable passphrase in one transaction. */
export async function saveRecoveryBackup(req: Request, res: Response) {
  const { publicKey, backup } = req.body ?? {}
  if (
    typeof publicKey !== "string" ||
    publicKey.length < 40 ||
    backup?.version !== 2 ||
    typeof backup.nonce !== "string" ||
    typeof backup.ciphertext !== "string" ||
    backup.nonce.length > 128 ||
    backup.ciphertext.length > 2048
  ) {
    return res.status(400).json({ error: "Invalid recovery backup" })
  }
  try {
    const saved = await db.transaction(async (tx) => {
      const [key] = await tx
        .select({ publicKey: userKeys.publicKey, recoveryBackup: userKeys.recoveryBackup })
        .from(userKeys)
        .where(eq(userKeys.userId, req.userId))
      if (key && (key.publicKey !== publicKey || (key.recoveryBackup as any)?.version === 3)) return false
      if (key) {
        await tx
          .update(userKeys)
          .set({ recoveryBackup: backup, updatedAt: new Date().toISOString() })
          .where(eq(userKeys.userId, req.userId))
      } else {
        await tx.insert(userKeys).values({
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
    if (!saved) return res.status(409).json({ error: "Chat key changed" })
    return res.status(200).json({ success: true })
  } catch (error) {
    logError("Save recovery backup failed", error)
    return res.status(500).json({ error: "Could not save recovery backup" })
  }
}
