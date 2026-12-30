import { randomUUID } from "node:crypto"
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
    const type = file.mimetype
    if (!type?.startsWith("image/") && type !== "application/pdf")
      throw new HttpError(400, "Choose a photo or PDF")
    const key = `splits/${req.params.id}/receipt-${randomUUID()}`
    try {
      await MediaService.uploadFile(key, file.path, type)
      const url = await MediaService.getPresignedUrl(key)
      await SplitService.replaceReceipt(req.params.id, req.userId, key, type)
      return { url, type }
    } catch (error) {
      await MediaService.discard(key)
      throw error
    }
  } finally {
    if (fs.existsSync(file.path)) fs.unlinkSync(file.path)
  }
})
