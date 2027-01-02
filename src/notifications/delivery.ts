import { and, eq, lte, sql } from "drizzle-orm"
import { randomUUID } from "node:crypto"
import { db } from "../db"
import {
  notificationPolicyOverrides,
  deviceTokens,
  notifications,
  notificationDeliveries as jobs,
  users,
} from "../db/schema"

import { allowedChannels, type NotificationChannel } from "./types"
import { getPolicy } from "./policy"

export type NotificationTransaction = Parameters<
  Parameters<typeof db.transaction>[0]
>[0]
const recipientFields = {
  email: users.email,
  deletedAt: users.deletedAt,
  notificationPush: users.notificationPush,
  notificationEmail: users.notificationEmail,
  notificationInApp: users.notificationInApp,
  notificationCategories: users.notificationCategories,
  isPlaceholder: users.isPlaceholder,
  isEmailVerified: users.isEmailVerified,
}
export async function recipient(tx: NotificationTransaction, id: string) {
  const [user] = await tx
    .select(recipientFields)
    .from(users)
    .where(eq(users.id, id))
  return user
}
export async function disabledChannels(
  tx: NotificationTransaction,
  event: string
) {
  const rows = await tx
    .select({ channel: notificationPolicyOverrides.channel })
    .from(notificationPolicyOverrides)
    .where(
      and(
        eq(notificationPolicyOverrides.event, event),
        eq(notificationPolicyOverrides.enabled, false)
      )
    )
  return new Set(rows.map((row) => row.channel))
}
export function eligible(
  event: string,
  channel: NotificationChannel,
  user: Awaited<ReturnType<typeof recipient>>
) {
  const policy = getPolicy(event)
  return (
    policy &&
    user &&
    !user.deletedAt &&
    policy.channels.includes(channel) &&
    user.notificationCategories[policy.category]?.[channel] !== false &&
    allowedChannels([channel], user).length > 0
  )
}

export async function notify(
  userId: string,
  title: string,
  body: string,
  data: Record<string, string> = {},
  event: string
) {
  return db.transaction((tx) => enqueue(tx, userId, title, body, data, event))
}

export async function enqueue(
  tx: NotificationTransaction,
  userId: string,
  title: string,
  body: string,
  data: Record<string, string>,
  event: string
) {
  const policy = getPolicy(event)
  if (!policy) throw new Error("Unknown notification event: " + event)
  const eventId = randomUUID()

  const user = await recipient(tx, userId)
  if (!user || user.deletedAt) return
  const disabled = await disabledChannels(tx, event)
  const rows: (typeof jobs.$inferInsert)[] = []
  for (const channel of policy.channels) {
    const base = { eventId, event, userId, channel }
    if (disabled.has(channel)) {
      rows.push({ ...base, status: "skipped", reason: "policy_disabled" })
      continue
    }
    if (!eligible(event, channel, user)) {
      rows.push({
        ...base,
        status: "skipped",
        reason: "preference_or_ineligible",
      })
      continue
    }
    const payload = { title, body, data }
    if (channel === "in_app") {
      await tx
        .insert(notifications)
        .values({
          id: eventId,
          userId,
          title,
          body,
          type: event,
          data: JSON.stringify(data),
        })
      rows.push({ ...base, status: "created" })
    } else if (channel === "push") {
      const devices = await tx
        .select({ id: deviceTokens.id })
        .from(deviceTokens)
        .where(eq(deviceTokens.userId, userId))
      if (!devices.length)
        rows.push({ ...base, status: "skipped", reason: "no_device" })
      for (const device of devices)
        rows.push({ ...base, deviceId: device.id, payload, status: "queued" })
    } else rows.push({ ...base, payload, status: "queued" })
  }
  if (rows.length) await tx.insert(jobs).values(rows)
}
