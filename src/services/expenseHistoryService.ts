import { sql } from "drizzle-orm"
import { db } from "../db"
import {
  activityLogs,
  category,
  expenseHistory,
  ExpenseSnapshot,
  splitExpenses,
  splitExpenseParticipants,
} from "../db/schema"
import { HttpError } from "../utils/http"
import { formatRupees, toPaise, toRupees } from "../utils/money"
import { at } from "../utils/time"
import type { Executor } from "./balanceService"
import { duringMembership } from "./groupHistory"
import { visibleDirectEntry } from "./directInvitations"
import { getPeople } from "./peopleService"

type Row = typeof expenseHistory.$inferSelect
type Bill = typeof splitExpenses.$inferSelect
type Participant = Pick<
  typeof splitExpenseParticipants.$inferSelect,
  "userId" | "amountOwed" | "splitValue"
>
export type Event = Pick<
  Row,
  "action" | "version" | "snapshot" | "expenseId" | "groupId" | "performedBy"
> & { hideDetails?: boolean }

export async function hasVisibilityGap(
  tx: Executor,
  group: string,
  created: string,
  updated: string
) {
  const { rows } = await tx.execute(sql`
    SELECT 1 FROM "groupDepartures" d WHERE d.group_id=${group} AND d.rejoined_at IS NOT NULL
      AND (${created}::timestamptz >= d.left_at AND ${created}::timestamptz < d.rejoined_at
        OR ${updated}::timestamptz >= d.left_at AND ${updated}::timestamptz < d.rejoined_at)
    LIMIT 1`)
  return rows.length > 0
}

export function snapshot(
  bill: Bill,
  participants: Participant[]
): ExpenseSnapshot {
  return {
    description: bill.description,
    totalAmount: Number(bill.totalAmount),
    paidBy: bill.paidBy,
    createdBy: bill.createdBy,
    createdAt: bill.createdAt,
    categoryId: bill.category,
    expenseDate: bill.expenseDate,
    splitType: bill.splitType,
    participants: participants.map((p) => ({
      userId: p.userId,
      amountOwed: Number(p.amountOwed),
      value: p.splitValue === null ? null : Number(p.splitValue),
    })),
  }
}

type Change = {
  field: string
  before: string | null
  after: string | null
  userId?: string
}
const day = (date: string) => at(date).format("YYYY-MM-DD")
const money = (value: number) => formatRupees(toPaise(value))

export function changes(before: ExpenseSnapshot, after: ExpenseSnapshot) {
  const result: Change[] = []
  const add = (
    field: string,
    a: string | null,
    b: string | null,
    userId?: string
  ) => {
    if (a !== b) result.push({ field, before: a, after: b, userId })
  }
  add("description", before.description, after.description)
  add("totalAmount", money(before.totalAmount), money(after.totalAmount))
  add("paidBy", before.paidBy, after.paidBy)
  add("category", String(before.categoryId), String(after.categoryId))
  add("expenseDate", day(before.expenseDate), day(after.expenseDate))
  add("splitType", before.splitType, after.splitType)
  const previous = new Map(before.participants.map((p) => [p.userId, p]))
  const current = new Map(after.participants.map((p) => [p.userId, p]))
  for (const id of new Set([...previous.keys(), ...current.keys()])) {
    const a = previous.get(id),
      b = current.get(id)
    add(
      "share",
      a ? money(a.amountOwed) : null,
      b ? money(b.amountOwed) : null,
      id
    )
    if (
      a &&
      b &&
      before.splitType === after.splitType &&
      ["percent", "shares", "adjust"].includes(after.splitType)
    ) {
      add(after.splitType, String(a.value ?? 0), String(b.value ?? 0), id)
    }
  }
  return result
}

const involved = (s: ExpenseSnapshot) =>
  new Set([s.createdBy, s.paidBy, ...s.participants.map((p) => p.userId)])
const share = (s: ExpenseSnapshot, id: string) =>
  toPaise(s.participants.find((p) => p.userId === id)?.amountOwed ?? 0)
const position = (s: ExpenseSnapshot, id: string) =>
  (s.paidBy === id ? toPaise(s.totalAmount) : 0) - share(s, id)

/** Only the recipient's own financial impact belongs on their lock screen. */
export function notifications(
  event: Event,
  actor: string,
  before?: ExpenseSnapshot
) {
  const { snapshot: after, action } = event
  const old = before ? involved(before) : new Set<string>()
  const current = involved(after)
  const messages: { id: string; title: string; body: string }[] = []
  for (const id of new Set([...old, ...current])) {
    if (id === event.performedBy) continue
    const previous = before ? share(before, id) : 0
    const next = action === "deleted" ? 0 : share(after, id)
    const was = before ? position(before, id) : 0
    const now = action === "deleted" ? 0 : position(after, id)
    if (previous === next && was === now) continue
    const title =
      !current.has(id) && before ? before.description : after.description
    let body: string
    if (action === "created" && id === after.paidBy)
      body = `${actor} recorded that you paid ${money(after.totalAmount)}. Your share is ${formatRupees(next)}.`
    else if (action === "deleted")
      body = `${actor} deleted this split. Your previous share was ${formatRupees(previous)}.`
    else if (!current.has(id))
      body = `${actor} removed you from this split. Your previous share was ${formatRupees(previous)}.`
    else if (
      before &&
      before.paidBy !== after.paidBy &&
      (id === before.paidBy || id === after.paidBy)
    ) {
      body = `${actor} changed the payer. ${id === after.paidBy ? "You are now the payer" : "You are no longer the payer"}. Your share is ${formatRupees(next)}.`
    } else if (!old.has(id))
      body = `${actor} added you to a split. Your share is ${formatRupees(next)}.`
    else if (previous !== next)
      body = `${actor} edited this split. Your share changed from ${formatRupees(previous)} to ${formatRupees(next)}.`
    else
      body = `${actor} edited this split. You get back ${formatRupees(now)} instead of ${formatRupees(was)}.`
    messages.push({ id, title, body })
  }
  return messages
}

/** Called inside the expense transaction. Activity keeps a stable link even
 * after deletion clears its live split_expense_id foreign key. */
export async function record(
  tx: Executor,
  event: Event,
  before?: ExpenseSnapshot
) {
  const { hideDetails, ...revision } = event
  const [saved] = await tx
    .insert(expenseHistory)
    .values(revision)
    .returning({ at: expenseHistory.createdAt })
  if (event.action === "baseline") return
  const { expenseId, groupId, performedBy, action, snapshot: s } = event
  const people = involved(s)
  const removed =
    before && !groupId
      ? [...involved(before)].filter((id) => !people.has(id))
      : []
  const verb =
    action === "created" ? "Added" : action === "updated" ? "Edited" : "Deleted"
  await tx.insert(activityLogs).values({
    userId: performedBy!,
    groupId,
    audience: groupId ? [] : [...people, ...removed],
    splitExpenseId: action === "deleted" ? null : expenseId,
    action: "expense_" + action,
    description: hideDetails
      ? "Deleted an expense"
      : `${verb} ${s.description} (${money(s.totalAmount)})`,
    createdAt: saved.at,
    metadata: JSON.stringify(
      hideDetails
        ? { expenseId }
        : {
            expenseId,
            description: s.description,
            totalAmount: s.totalAmount,
            paidBy: s.paidBy,
            ...(removed.length
              ? { removed, previousDescription: before!.description }
              : {}),
          }
    ),
  })
}

// The same predicate drives the detail badge and the timeline. A removal
// grants only a marker, never the replacement snapshot or any later edits.
const directAccess = (viewer: string, alias: "h" | "prev") => {
  const data = sql.raw(alias + ".snapshot")
  return sql`(${data}->>'createdBy' = ${viewer} OR ${data}->>'paidBy' = ${viewer}
    OR ${data}->'participants' @> ${JSON.stringify([{ userId: viewer }])}::jsonb)`
}

const visibleRows = (id: string, viewer: string) => sql`
  FROM "expenseHistory" h
  LEFT JOIN "expenseHistory" prev ON h.group_id IS NULL AND prev.expense_id=h.expense_id AND prev.version=h.version-1
  WHERE h.expense_id=${id} AND (
    (h.group_id IS NULL AND ${visibleDirectEntry(viewer, "expense", sql`h.expense_id`)} AND (${directAccess(viewer, "h")} OR ${directAccess(viewer, "prev")}))
    OR (h.group_id IS NOT NULL AND (
      EXISTS(SELECT 1 FROM "groupMembers" m WHERE m."groupId"=h.group_id AND m."userId"=${viewer})
      OR EXISTS(SELECT 1 FROM "groupDepartures" d WHERE d.group_id=h.group_id AND d.user_id=${viewer}
        AND d.rejoined_at IS NULL AND d.deleted_at IS NULL)
    ) AND ${duringMembership(viewer, sql`h.group_id`, sql`h.created_at`)}
      AND ${duringMembership(viewer, sql`h.group_id`, sql`(h.snapshot->>'createdAt')::timestamptz`)})
  )`

export async function historyCount(ex: Executor, id: string, viewer: string) {
  const { rows } = await ex.execute(
    sql`SELECT count(*)::int AS n ${visibleRows(id, viewer)}`
  )
  return Number(rows[0].n)
}

export async function getHistory(id: string, viewer: string) {
  const { rows } = await db.execute(sql`
    SELECT h.version,h.action,h.created_at AS "createdAt",h.performed_by AS "performedBy",
      CASE WHEN h.group_id IS NOT NULL OR ${directAccess(viewer, "h")} THEN h.snapshot END AS snapshot
    ${visibleRows(id, viewer)} ORDER BY h.version`)
  const records = rows as (Omit<Row, "snapshot"> & {
    snapshot: ExpenseSnapshot | null
  })[]
  if (!records.length) throw new HttpError(404, "Split not found")
  const last = records[records.length - 1]
  // A deletion repeats the prior version. Use only the last one this viewer
  // could see, even when a different version was current during their absence.
  if (last.action === "deleted") {
    const visible = records[records.length - 2]?.snapshot
    if (!visible) throw new HttpError(404, "Split not found")
    last.snapshot = visible
  }
  const final = last.snapshot ?? records[records.length - 2]?.snapshot
  if (!final) throw new HttpError(404, "Split not found")
  const [people, categories] = await Promise.all([
    getPeople(
      records.flatMap((r) => [
        ...(r.performedBy ? [r.performedBy] : []),
        ...(r.snapshot ? involved(r.snapshot) : []),
      ])
    ),
    db.select().from(category),
  ])
  const name = (id: string) => people.get(id)?.name ?? "Deleted user"
  const categoryName = (id: string) =>
    categories.find((c) => String(c.id) === id)?.name ?? "Uncategorised"
  const history = records
    .map((row, i) => {
      const prev = records[i - 1]
      const s = row.snapshot
      const contiguous = prev?.snapshot && prev.version === row.version - 1
      const edits =
        s && contiguous && row.action === "updated"
          ? changes(prev.snapshot!, s)
          : []
      return {
        version: i + 1,
        createdAt: row.createdAt,
        action: !s
          ? "removed"
          : row.action === "updated" && !contiguous
            ? "joined"
            : row.action,
        performedBy: row.performedBy
          ? { id: row.performedBy, name: name(row.performedBy) }
          : null,
        description: s?.description ?? prev.snapshot!.description,
        totalAmount: s?.totalAmount ?? prev.snapshot!.totalAmount,
        yourShare:
          s && row.action !== "deleted" ? toRupees(share(s, viewer)) : 0,
        changes: edits.map((c) => {
          const display = (v: string | null) =>
            v === null
              ? null
              : c.field === "paidBy"
                ? name(v)
                : c.field === "category"
                  ? categoryName(v)
                  : v
          return {
            ...c,
            before: display(c.before),
            after: display(c.after),
            name: c.userId ? name(c.userId) : undefined,
          }
        }),
      }
    })
    .reverse()
  return {
    expenseId: id,
    totalVersions: history.length,
    history,
    isDeleted: last.action === "deleted",
    removed: !last.snapshot,
    expense: {
      ...final,
      id,
      paidByName: name(final.paidBy),
      createdByName: name(final.createdBy),
      category: categoryName(String(final.categoryId)),
      canEdit: false,
      participants: final.participants.map((p) => ({
        ...p,
        name: name(p.userId),
        profilePicture: null,
      })),
    },
  }
}
