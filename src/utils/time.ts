import dayjs from "dayjs"
import isoWeek from "dayjs/plugin/isoWeek.js"
import timezone from "dayjs/plugin/timezone.js"
import utc from "dayjs/plugin/utc.js"

dayjs.extend(isoWeek)
dayjs.extend(utc)
dayjs.extend(timezone)

/**
 * Days and months follow this clock, not the server's, which runs in UTC.
 * Without it, anything spent before 5:30 am on the 1st lands in last month.
 */
export const ZONE = process.env.APP_TIMEZONE || "Asia/Kolkata"

export const now = () => dayjs().tz(ZONE)

/** A moment, or a plain day like "2026-12-01", on our clock. */
export const at = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? dayjs.tz(value, ZONE)
    : dayjs(value).tz(ZONE)

/** The first moment of a month; this month unless told otherwise. */
export const monthStart = (month?: number, year?: number) => {
  const today = now()
  const mm = String(month ?? today.month() + 1).padStart(2, "0")
  return at(`${year ?? today.year()}-${mm}-01`)
}
