import { and, eq, lte, sql } from "drizzle-orm"
import { db } from "../db"
import { notificationDeliveries as jobs } from "../db/schema"
import { recipient, eligible, disabledChannels } from "./delivery"
import { logError } from "../utils/error"
import { adapters } from "./adapters"
import type { NotificationChannel } from "./types"
export async function processNextDelivery() {
  return db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.status, "queued"), lte(jobs.availableAt, sql`now()`)))
      .orderBy(jobs.availableAt, jobs.id)
      .limit(1)
      .for("update", { skipLocked: true })
    if (!job) return false
    const channel = job.channel as NotificationChannel
    const user = await recipient(tx, job.userId)
    const attempts = job.attempts + 1
    let result: Partial<typeof jobs.$inferInsert>
    try {
      const adapter = adapters[channel]
      const disabled = await disabledChannels(tx, job.event)
      const outcome = disabled.has(channel)
        ? { status: "skipped", reason: "policy_disabled" }
        : eligible(job.event, channel, user) && adapter
          ? await adapter(tx, job, user.email)
          : { status: "skipped", reason: "preference_or_ineligible" }
      result = { ...outcome, payload: null, reason: outcome.reason ?? null }
    } catch (error) {
      const retry =
        attempts < 5 &&
        !(
          error instanceof Error && /HTTP 4(?!08|09|29)\d\d/.test(error.message)
        )
      result = {
        status: retry ? "queued" : "failed",
        reason: "provider_error",
        availableAt: new Date(Date.now() + 30000 * 2 ** (attempts - 1)),
        ...(!retry && { payload: null }),
      }
    }
    await tx
      .update(jobs)
      .set({ ...result, attempts })
      .where(eq(jobs.id, job.id))
    return true
  })
}

export function startDeliveryWorker() {
  let running = false
  const timer = setInterval(async () => {
    if (running) return
    running = true
    try {
      for (let i = 0; i < 50 && (await processNextDelivery()); i++) {}
    } catch (error) {
      logError("Notification worker failed", error)
    } finally {
      running = false
    }
  }, 1000)
  timer.unref()
  return () => clearInterval(timer)
}
