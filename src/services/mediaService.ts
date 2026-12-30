import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3"
import { getSignedUrl } from "@aws-sdk/s3-request-presigner"
import { r2Client, R2_BUCKET_NAME } from "../config/r2"
import fs from "fs"
import { logError } from "../utils/error"

/** Default presigned URL expiry: 1 hour */
const DEFAULT_EXPIRY = 3600

class MediaService {
  /**
   * Uploads a file buffer to R2.
   * @returns The R2 object key.
   */
  async uploadFile(
    key: string,
    filePath: string,
    contentType: string = "image/jpeg"
  ): Promise<string> {
    await this.uploadBytes(
      key,
      await fs.promises.readFile(filePath),
      contentType
    )
    fs.unlinkSync(filePath)
    return key
  }

  async uploadBytes(key: string, fileBuffer: Buffer, contentType: string) {
    await r2Client.send(
      new PutObjectCommand({
        Bucket: R2_BUCKET_NAME,
        Key: key,
        Body: fileBuffer,
        ContentType: contentType,
      })
    )
  }

  // A cleanup failure must not turn an already committed change into a retry.
  async discard(key: string) {
    await this.deleteFile(key).catch((error) =>
      logError("Could not remove unused media " + key, error)
    )
  }

  /**
   * Generates a presigned URL for reading a private R2 object.
   * @param key - The R2 object key (e.g. "users/123/profile")
   * @param expiresIn - URL validity in seconds (default: 1 hour)
   */
  async getPresignedUrl(
    key: string,
    expiresIn: number = DEFAULT_EXPIRY
  ): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: R2_BUCKET_NAME,
      Key: key,
    })

    return getSignedUrl(r2Client, command, { expiresIn })
  }

  /**
   * Uploads a user's profile picture and returns the presigned URL.
   * @returns { key, url } - The R2 key and a presigned URL for immediate use.
   */
  async uploadProfilePicture(
    userId: string,
    filePath: string,
    contentType: string = "image/jpeg"
  ): Promise<{ key: string; url: string }> {
    const key = `users/${userId}/profile`

    await this.uploadFile(key, filePath, contentType)
    const url = await this.getPresignedUrl(key)

    return { key, url }
  }

  async deleteFile(key: string) {
    await r2Client.send(
      new DeleteObjectCommand({ Bucket: R2_BUCKET_NAME, Key: key })
    )
  }

  /**
   * A link the app can show for a stored profile picture. Pictures from Google
   * are already links; ours are private files that need a signed one.
   */
  async photoUrl(stored: string | null): Promise<string | null> {
    if (!stored || /^https?:/i.test(stored)) return stored || null
    try {
      return await this.getPresignedUrl(stored)
    } catch {
      return null
    }
  }
}

export default new MediaService()
