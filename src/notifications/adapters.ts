import { and, eq } from "drizzle-orm"
import { deviceTokens, notificationDeliveries as jobs } from "../db/schema"
import type { NotificationChannel } from "./types"
import type { NotificationTransaction as Tx } from "./delivery"
import firebase from "../firebaseAdmin"
import { sendNotificationEmail } from "../utils/sendMail"
type Job = typeof jobs.$inferSelect
type Outcome = { status: "accepted" | "skipped" | "failed"; reason?: string }
type Adapter = (tx: Tx, job: Job, email: string) => Promise<Outcome>
export const adapters: Partial<Record<NotificationChannel, Adapter>> = {
  email: async (_tx, job, email) => {
    const { title, body } = job.payload!
    await sendNotificationEmail({ email, title, body, idempotencyKey: job.id })
    return { status: "accepted" }
  },
  push: async (tx, job) => {
    const [device] = await tx
      .select()
      .from(deviceTokens)
      .where(
        and(
          eq(deviceTokens.id, job.deviceId!),
          eq(deviceTokens.userId, job.userId)
        )
      )
    if (!device) return { status: "skipped", reason: "device_removed" }
    const { title, body, data } = job.payload!
    const result = await firebase
      .messaging()
      .sendEachForMulticast({
        tokens: [device.token],
        notification: { title, body },
        data: { ...data, type: job.event },
        android: {
          priority: "high",
          notification: { channelId: "default", sound: "default" },
        },
        apns: { payload: { aps: { sound: "default", badge: 1 } } },
      })
    const response = result.responses[0]
    if (response.success) return { status: "accepted" }
    if (
      response.error?.code === "messaging/registration-token-not-registered"
    ) {
      await tx.delete(deviceTokens).where(eq(deviceTokens.id, device.id))
      return { status: "skipped", reason: "invalid_token" }
    }
    throw new Error("Push delivery failed")
  },
}
