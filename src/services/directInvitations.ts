import { createHash } from "node:crypto"
import { sql, SQL } from "drizzle-orm"
import { provisionalEntries, ExpenseSnapshot } from "../db/schema"
import type { Executor } from "./balanceService"
import { HttpError } from "../utils/http"
import { toPaise, toRupees } from "../utils/money"

type Kind = "expense" | "payment"

// Direct writes, signups and invite decisions must agree on whether a contact
// has joined. Keep the lock until the transaction commits.
export const lockDirectLedger = (tx: Executor) =>
  tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended('trakio-direct-invitations',0))`
  )

export const visibleDirectEntry = (viewer: string, kind: Kind, id: SQL) =>
  sql`NOT EXISTS (SELECT 1 FROM "provisionalEntries" pending
    WHERE pending.kind=${kind} AND pending.entry_id=(${id})::uuid
      AND pending.invitee_id=${viewer} AND pending.status<>'accepted')`

export const countDirectEntry = (kind: Kind, id: SQL, from: SQL, to: SQL) =>
  sql`NOT EXISTS (SELECT 1 FROM "provisionalEntries" declined WHERE declined.kind=${kind} AND declined.entry_id=${id} AND declined.invitee_id IN (${from},${to}) AND declined.status='declined')`

export async function canSeeEntry(
  tx: Executor,
  viewer: string,
  kind: Kind,
  id: string
) {
  const { rows } = await tx.execute(
    sql`SELECT ${visibleDirectEntry(viewer, kind, sql`${id}`)} AS visible`
  )
  return rows[0].visible === true
}

/** Verify the creator's connection and the actual debtor-creditor pairs.
 * For legacy expenses, allow unchanged or reduced obligations.
 */
export async function validateDirect(
  tx: Executor,
  actor: string,
  next: ExpenseSnapshot,
  previous?: ExpenseSnapshot,
  expenseId?: string
) {
  const ids = [
    ...new Set([actor, next.paidBy, ...next.participants.map((p) => p.userId)]),
  ]
  const { rows } = await tx.execute(sql`
    SELECT u.id,u."isPlaceholder" AS placeholder,
      ARRAY(SELECT f.friend_id FROM friends f WHERE f.user_id=u.id AND f.status='accepted') AS friends,
      EXISTS(SELECT 1 FROM friends f WHERE f.user_id=${actor} AND f.friend_id=u.id AND f.status='pending') AS invited
    FROM users u WHERE u.id IN (${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`,`
    )}) AND u."deletedAt" IS NULL`)
  const people = new Map(
    (
      rows as {
        id: string
        placeholder: boolean
        friends: string[]
        invited: boolean
      }[]
    ).map((p) => [p.id, p])
  )
  const provisional = new Set<string>()
  const changed = new Set<string>()
  const requireConnection = (a: string, b: string) => {
    if (a === b) return
    const left = people.get(a),
      right = people.get(b)
    if (left?.friends.includes(b) && !left.placeholder && !right?.placeholder)
      return
    // A placeholder can only create a provisional financial relationship with
    // their own inviter, never with arbitrary third parties.
    const contact = a === actor ? right : b === actor ? left : undefined
    if (contact?.placeholder && contact.invited) {
      provisional.add(contact.id)
      return
    }
    throw new HttpError(
      403,
      a === actor || b === actor
        ? "Add this person as a friend before splitting directly"
        : "The payer must be friends with everyone who owes them in a direct split"
    )
  }
  const priorShare = (id: string) =>
    previous?.participants.find((p) => p.userId === id)
  const payerChanged = previous?.paidBy !== next.paidBy
  if (payerChanged) {
    requireConnection(actor, next.paidBy)
    changed.add(next.paidBy)
  }
  for (const p of next.participants) {
    const before = priorShare(p.userId)
    if (
      !before ||
      payerChanged ||
      toPaise(p.amountOwed) > toPaise(before.amountOwed)
    ) {
      changed.add(p.userId)
      changed.add(next.paidBy)
      requireConnection(actor, p.userId)
      if (p.amountOwed > 0) requireConnection(next.paidBy, p.userId)
    }
  }
  if (expenseId && changed.size) {
    const { rows } =
      await tx.execute(sql`SELECT 1 FROM "provisionalEntries" WHERE kind='expense' AND entry_id=${expenseId}
      AND (status='declined' OR (status='pending' AND inviter_id<>${actor})) AND invitee_id IN (${sql.join(
        [...changed].map((id) => sql`${id}::uuid`),
        sql`,`
      )}) LIMIT 1`)
    if (rows.length)
      throw new HttpError(403, "Create a new split for this invitation")
  }
  return [...provisional]
}

export async function recordProvisional(
  tx: Executor,
  kind: Kind,
  entryId: string,
  inviterId: string,
  contacts: string[]
) {
  if (!contacts.length) return
  await tx
    .insert(provisionalEntries)
    .values(
      contacts.map((inviteeId) => ({ kind, entryId, inviteeId, inviterId }))
    )
    .onConflictDoNothing()
}

export async function recordPayment(
  tx: Executor,
  batchId: string,
  inviter: string,
  invitee: string
) {
  const { rows } = await tx.execute(sql`
    SELECT 1 FROM "provisionalEntries" WHERE kind='expense' AND inviter_id=${inviter} AND invitee_id=${invitee} AND status='pending' LIMIT 1`)
  if (!rows.length) return
  await recordProvisional(tx, "payment", batchId, inviter, [invitee])
}

/** Review only the records associated with this particular invitation.
 * A fingerprint binds acceptance to the expense versions and payments reviewed.
 */
export async function reviewInvitation(
  tx: Executor,
  invitee: string,
  inviter: string
) {
  const { rows } = await tx.execute(sql`
    SELECT i.kind,i.entry_id AS id,h.version,h.snapshot,h.action,
      s.amount::float8 AS amount,s.payer_id AS payer,s.payee_id AS payee,s.note,s.settled_at AS "paymentDate",
      trim(payer."firstName" || ' ' || payer."lastName") AS "paidByName"
    FROM "provisionalEntries" i
    LEFT JOIN LATERAL (
      SELECT version,snapshot,action FROM "expenseHistory" WHERE expense_id=i.entry_id ORDER BY version DESC LIMIT 1
    ) h ON i.kind='expense'
    LEFT JOIN settlements s ON i.kind='payment' AND s.batch_id=i.entry_id AND s.group_id IS NULL
    LEFT JOIN users payer ON payer.id=COALESCE((h.snapshot->>'paidBy')::uuid,s.payer_id)
    WHERE i.invitee_id=${invitee} AND i.inviter_id=${inviter} AND i.status='pending'
    ORDER BY i.kind,i.entry_id`)
  if (!rows.length) return null
  let balance = 0
  const entries = rows.map((r) => {
    if (r.kind === "expense" && r.snapshot) {
      const s = r.snapshot as ExpenseSnapshot
      const share = s.participants.find((p) => p.userId === invitee)?.amountOwed
      const active =
        r.action !== "deleted" && (s.paidBy === invitee || share !== undefined)
      const effect = active
        ? s.paidBy === invitee
          ? s.participants
              .filter((p) => p.userId !== invitee)
              .reduce((sum, p) => sum + toPaise(p.amountOwed), 0)
          : -toPaise(share ?? 0)
        : 0
      balance += effect
      return {
        id: r.id,
        kind: "expense",
        description: s.description,
        paidByName: r.paidByName,
        date: s.expenseDate,
        amount: s.totalAmount,
        yourEffect: toRupees(effect),
        active,
      }
    }
    const active = r.amount !== null
    const effect = active
      ? (r.payer === invitee ? 1 : -1) * toPaise(r.amount)
      : 0
    balance += effect
    return {
      id: r.id,
      kind: "payment",
      description: "Payment" + (r.note ? " · " + r.note : ""),
      paidByName: r.paidByName,
      date: r.paymentDate,
      amount: Number(r.amount ?? 0),
      yourEffect: toRupees(effect),
      active,
    }
  })
  return {
    token: createHash("sha256").update(JSON.stringify(rows)).digest("hex"),
    balance: toRupees(balance),
    entries,
  }
}

export async function decideInvitation(
  tx: Executor,
  invitee: string,
  inviter: string,
  accept: boolean,
  token?: string
) {
  const review = await reviewInvitation(tx, invitee, inviter)
  if (accept && review && token !== review.token)
    throw new HttpError(
      409,
      token
        ? "The invitation has changed. Review the updated expenses before accepting."
        : "Open Friends and review the previous expenses before accepting this invitation"
    )
  await tx.execute(sql`UPDATE "provisionalEntries" SET status=${accept ? "accepted" : "declined"}
    WHERE invitee_id=${invitee} AND inviter_id=${inviter} AND status='pending'`)
}
