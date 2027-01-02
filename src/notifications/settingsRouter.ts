import { Router } from "express"
import { desc, eq, sql } from "drizzle-orm"
import { db } from "../db"
import {
  notificationPolicyOverrides,
  users,
  notificationDeliveries as deliveries,
} from "../db/schema"
import { handle, HttpError } from "../utils/http"
import { policies } from "./policy"
import type { NotificationChannel } from "./types"

export const settingsRouter = Router()
const channels: NotificationChannel[] = ["in_app", "push", "email"]
const categories = Object.fromEntries(
  [...new Set(Object.values(policies).map((p) => p.category))].map(
    (category) => [
      category,
      channels.filter((channel) =>
        Object.values(policies).some(
          (p) => p.category === category && p.channels.includes(channel)
        )
      ),
    ]
  )
)
settingsRouter.get(
  "/categories",
  handle(async (req) => {
    const [user] = await db
      .select({ overrides: users.notificationCategories })
      .from(users)
      .where(eq(users.id, req.userId))
    return { categories, overrides: user.overrides }
  })
)
settingsRouter.patch(
  "/categories",
  handle(async (req) => {
    const { category, channel, enabled } = req.body ?? {}
    if (
      typeof category !== "string" ||
      !Object.prototype.hasOwnProperty.call(categories, category) ||
      !categories[category].includes(channel) ||
      typeof enabled !== "boolean"
    )
      throw new HttpError(400, "Invalid category preference")
    const [user] = await db
      .update(users)
      .set({
        notificationCategories: sql`${users.notificationCategories} || jsonb_build_object(${category}::text, coalesce(${users.notificationCategories}->${category}::text,'{}'::jsonb) || jsonb_build_object(${channel}::text,${enabled}::boolean))`,
      })
      .where(eq(users.id, req.userId))
      .returning({ overrides: users.notificationCategories })
    return { categories, overrides: user.overrides }
  })
)
const isOperator = (userId: string) =>
  (process.env.NOTIFICATION_ADMIN_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .includes(userId)
settingsRouter.get(
  "/policy",
  handle(async (req) => ({
    events: policies,
    overrides: await db.select().from(notificationPolicyOverrides),
    canEdit: isOperator(req.userId),
  }))
)
settingsRouter.patch(
  "/policy",
  handle(async (req) => {
    if (!isOperator(req.userId))
      throw new HttpError(403, "Operator access required")
    const { event, channel, enabled } = req.body ?? {}
    if (
      typeof event !== "string" ||
      !Object.prototype.hasOwnProperty.call(policies, event) ||
      !policies[event].channels.includes(channel) ||
      typeof enabled !== "boolean"
    )
      throw new HttpError(400, "Invalid policy change")
    await db
      .insert(notificationPolicyOverrides)
      .values({ event, channel, enabled })
      .onConflictDoUpdate({
        target: [
          notificationPolicyOverrides.event,
          notificationPolicyOverrides.channel,
        ],
        set: { enabled },
      })
    return { event, channel, enabled }
  })
)
settingsRouter.get(
  "/deliveries",
  handle(async (req) => {
    const isAdmin = isOperator(req.userId)
    const owner = isAdmin ? undefined : eq(deliveries.userId, req.userId)
    return db
      .select({
        id: deliveries.id,
        eventId: deliveries.eventId,
        userId: deliveries.userId,
        event: deliveries.event,
        channel: deliveries.channel,
        status: deliveries.status,
        attempts: deliveries.attempts,
        reason: deliveries.reason,
        createdAt: deliveries.createdAt,
      })
      .from(deliveries)
      .where(owner)
      .orderBy(desc(deliveries.createdAt))
      .limit(100)
  })
)
