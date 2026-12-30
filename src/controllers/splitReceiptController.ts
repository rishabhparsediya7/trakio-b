import { eq } from "drizzle-orm"
import { db } from "../db"
import { splitExpenses } from "../db/schema"
import SplitService from "../services/splitService"
import MediaService from "../services/mediaService"
import { handle, HttpError } from "../utils/http"
import fs from "fs"

export const uploadSplitReceipt = handle(async (req) => {
  const file = req.file
  if (!file?.path) throw new HttpError(400, "Choose a receipt")
  try {
    const split = await SplitService.details(req.params.id, req.userId)
    if (!split.canEdit) throw new HttpError(403, "This split is read-only")
    const type =
      file.mimetype === "application/pdf" ? "application/pdf" : file.mimetype
    if (!type?.startsWith("image/") && type !== "application/pdf")
      throw new HttpError(400, "Choose a photo or PDF")
    const key = `splits/${req.params.id}/receipt-${Date.now()}`
    await MediaService.uploadFile(key, file.path, type)
    const [previous] = await db
      .select({ key: splitExpenses.receiptKey })
      .from(splitExpenses)
      .where(eq(splitExpenses.id, req.params.id))
    await db
      .update(splitExpenses)
      .set({ receiptKey: key, receiptType: type })
      .where(eq(splitExpenses.id, req.params.id))
    if (previous?.key)
      await MediaService.deleteFile(previous.key).catch(() => {})
    return { url: await MediaService.getPresignedUrl(key), type }
  } finally {
    if (fs.existsSync(file.path)) fs.unlinkSync(file.path)
  }
})
