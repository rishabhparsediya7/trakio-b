import { and, eq, gt, inArray, sql, SQL } from "drizzle-orm"
import crypto from "crypto"
import { db } from "../db"
import {
  groups,
  ExpenseSnapshot,
  groupDepartures,
  notifications,
  reminderCooldowns,
  settlements,
  splitExpenseParticipants,
  splitExpenses,
  users,
} from "../db/schema"
import { notify, enqueue } from "../notifications/delivery"
import { logError } from "../utils/error"
import {
  canViewSplitExpense,
  duringMembership,
  lockGroup,
  previouslySettled,
  visibleExpense,
} from "./groupHistory"
import { HttpError } from "../utils/http"
import {
  computeShares,
  formatRupees,
  SplitType,
  toPaise,
  toRupees,
} from "../utils/money"
import { sendReminderEmail, sendSplitInviteEmail } from "../utils/sendMail"
import { containing } from "../utils/text"
import * as History from "./expenseHistoryService"
import * as Direct from "./directInvitations"
import * as Relationships from "./relationshipService"
import ActivityService from "./activityService"
import { Executor, getPositions, Part, sumParts } from "./balanceService"
import BudgetService from "./budgetService"
import CategoryService from "./categoryService"
import MediaService from "./mediaService"
import GroupChatService from "./groupChatService"
import { getName, getPeople } from "./peopleService"

interface SplitInput {
  version?: number
  description: string
  totalAmount: number
  category?: number | null
  /** The person chose the category, rather than leaving the guess. */
  categoryPicked?: boolean
  expenseDate?: string
  paidBy: string
  splitType: SplitType
  participants: { userId: string; value?: number }[]
}

interface EntryFilter {
  userId: string
  groupId?: string
  friendId?: string
  search?: string
  limit: number
  offset: number
}

export interface Entry {
  kind: "expense" | "payment"
  id: string
  groupId: string | null
  groupName: string | null
  description: string | null
  amount: number
  categoryId: number | null
  category: string | null
  date: string
  splitType: string | null
  paidBy: string
  paidByName: string
  paidTo: string | null
  paidToName: string | null
  canUndo: boolean
  batchId: string | null
  yourShare: number
  /** With a friend filter: their share of an expense. */
  theirShare: number | null
  yourEffect: number
  addedAt: string
}

const APP_URL = () => process.env.APP_INVITE_URL || "https://trakio.app"

const involved = (snapshot: ExpenseSnapshot) => [
  snapshot.createdBy,
  snapshot.paidBy,
  ...snapshot.participants.map((p) => p.userId),
]

const lockedExpense = (alias: SQL) =>
  previouslySettled(
    sql`${alias}.group_id`,
    sql`${alias}.created_at`,
    sql`SELECT ${alias}.paid_by UNION SELECT ${alias}.created_by UNION SELECT member.user_id FROM "splitExpenseParticipants" member WHERE member.split_expense_id = ${alias}.id`
  )
const lockedPayment = (alias: SQL) =>
  previouslySettled(
    sql`${alias}.group_id`,
    sql`${alias}.settled_at`,
    sql`${alias}.payer_id, ${alias}.payee_id`
  )
const loadExpense = async (id: string, ex: Executor = db) => {
  const [expense] = await ex
    .select({
      row: splitExpenses,
      version: sql<number>`COALESCE((SELECT max(version) FROM "expenseHistory" WHERE expense_id=${id}),0)`,
      locked: sql<boolean>`${lockedExpense(sql`${splitExpenses}`)}`,
    })
    .from(splitExpenses)
    .where(eq(splitExpenses.id, id))
  if (!expense) throw new HttpError(404, "Split not found")
  const participants = await ex
    .select({
      userId: splitExpenseParticipants.userId,
      amountOwed: splitExpenseParticipants.amountOwed,
      splitValue: splitExpenseParticipants.splitValue,
    })
    .from(splitExpenseParticipants)
    .where(eq(splitExpenseParticipants.splitExpenseId, id))
  return {
    ...expense.row,
    version: expense.version,
    locked: expense.locked,
    participants,
  }
}

const canChange = (
  expense: { createdBy: string; paidBy: string; locked: boolean },
  userId: string
) =>
  !expense.locked && (expense.createdBy === userId || expense.paidBy === userId)

// Lock first, then read the latest version in a new statement. A waiting
// transaction must see the revision that just committed.
async function editable(tx: Executor, id: string, userId: string) {
  const [row] = await tx
    .select({ groupId: splitExpenses.groupId })
    .from(splitExpenses)
    .where(eq(splitExpenses.id, id))
  if (!row) throw new HttpError(404, "Split not found")
  const roster = row.groupId ? await lockGroup(tx, row.groupId, userId) : null
  if (!row.groupId) {
    await Direct.lockDirectLedger(tx)
    if (!(await Direct.canSeeEntry(tx, userId, "expense", id)))
      throw new HttpError(404, "Split not found")
  }
  await tx
    .select({ id: splitExpenses.id })
    .from(splitExpenses)
    .where(eq(splitExpenses.id, id))
    .for("update")
  const bill = await loadExpense(id, tx)
  if (!canChange(bill, userId))
    throw new HttpError(403, "This split is read-only")
  const prior = History.snapshot(bill, bill.participants)
  if (!bill.version) {
    // Imports and demo fixtures may have bypassed the normal creation path.
    await History.record(tx, {
      expenseId: id,
      groupId: bill.groupId,
      version: 1,
      snapshot: prior,
      performedBy: null,
      action: "baseline",
    })
  }
  return { bill, prior, version: bill.version || 1, roster }
}

function requireVersion(actual: number, expected?: number) {
  if (expected !== actual)
    throw new HttpError(
      409,
      "This split may have changed. Reopen it to see the latest version."
    )
}

class SplitService {
  // ---- Expenses ----------------------------------------------------------

  async create(userId: string, groupId: string | null, input: SplitInput) {
    const shares = this.check(userId, groupId, input)
    const category =
      input.category ||
      (await CategoryService.resolve(userId, input.description))
    const event = await db.transaction(async (tx) => {
      if (groupId) {
        const { memberIds } = await lockGroup(tx, groupId, userId)
        await this.checkRoster(tx, groupId, memberIds, input)
      }
      if (!groupId) await Direct.lockDirectLedger(tx)
      const [created] = await tx
        .insert(splitExpenses)
        .values({
          ...this.columns(input),
          category,
          createdBy: userId,
          groupId,
          createdAt: sql`clock_timestamp()`,
          updatedAt: sql`clock_timestamp()`,
        })
        .returning()
      const people = this.shareRows(created.id, input, shares)
      await tx.insert(splitExpenseParticipants).values(people)
      const saved: History.Event = {
        expenseId: created.id,
        groupId,
        version: 1,
        performedBy: userId,
        action: "created",
        snapshot: History.snapshot(created, people),
      }
      if (!groupId) {
        await Relationships.requireNoNewClosedPair(tx, involved(saved.snapshot))
        const contacts = await Direct.validateDirect(tx, userId, saved.snapshot)
        await Direct.recordProvisional(
          tx,
          "expense",
          created.id,
          userId,
          contacts
        )
      }
      if (!groupId)
        await Relationships.requireClosedBalances(tx, involved(saved.snapshot))
      await History.record(tx, saved)
      return { saved, created }
    })

    await this.learn(userId, input)
    const ids = input.participants.map((p) => p.userId)
    await this.announce(event.saved)
    this.checkBudgets("added", userId, event.created, input, shares)
    if (groupId)
      this.inviteNewPeople(userId, input.description, ids).catch((error) =>
        logError("Invite emails failed", error)
      )
    return this.details(event.created.id, userId)
  }

  async update(id: string, userId: string, input: SplitInput) {
    const result = await db.transaction(async (tx) => {
      const { bill, prior, version, roster } = await editable(tx, id, userId)
      if (bill.groupId && roster)
        await this.checkRoster(
          tx,
          bill.groupId,
          roster.memberIds,
          input,
          bill.createdAt
        )
      requireVersion(version, input.version)
      const shares = this.check(userId, bill.groupId, input)
      const columns = this.columns(input)
      if (!input.expenseDate) columns.expenseDate = bill.expenseDate
      if (input.category === undefined) columns.category = bill.category
      const people = this.shareRows(id, input, shares)
      const next = History.snapshot({ ...bill, ...columns }, people)
      if (!History.changes(prior, next).length) return null
      if (!bill.groupId) {
        await Relationships.requireNoNewClosedPair(
          tx,
          involved(next),
          involved(prior)
        )
        const contacts = await Direct.validateDirect(
          tx,
          userId,
          next,
          prior,
          id
        )
        await Direct.recordProvisional(tx, "expense", id, userId, contacts)
      }
      const [updated] = await tx
        .update(splitExpenses)
        .set({ ...columns, updatedAt: sql`clock_timestamp()` })
        .where(eq(splitExpenses.id, id))
        .returning()
      await tx
        .delete(splitExpenseParticipants)
        .where(eq(splitExpenseParticipants.splitExpenseId, id))
      await tx.insert(splitExpenseParticipants).values(people)
      const saved: History.Event = {
        expenseId: id,
        groupId: bill.groupId,
        performedBy: userId,
        action: "updated",
        version: version + 1,
        snapshot: History.snapshot(updated, people),
      }
      if (!bill.groupId)
        await Relationships.requireClosedBalances(tx, [
          ...involved(prior),
          ...involved(next),
        ])
      await History.record(tx, saved, prior)
      return { saved, prior, updated, shares }
    })
    if (result) {
      await this.learn(userId, input)
      await this.announce(result.saved, result.prior)
      this.checkBudgets("edited", userId, result.updated, input, result.shares)
    }
    return this.details(id, userId)
  }

  async replaceReceipt(id: string, userId: string, key: string, type: string) {
    // Serialize replacements with edits and deletion. Recheck permissions
    // after the upload, in case the split changed while R2 was writing.
    const previous = await db.transaction(async (tx) => {
      const { bill } = await editable(tx, id, userId)
      await tx
        .update(splitExpenses)
        .set({ receiptKey: key, receiptType: type })
        .where(eq(splitExpenses.id, id))
      return bill.receiptKey
    })
    if (previous) await MediaService.discard(previous)
  }

  /** A deletion keeps the final snapshot and all independent payments. */
  async remove(id: string, userId: string, expected?: number) {
    const { event, receiptKey } = await db.transaction(async (tx) => {
      const { bill, prior, version } = await editable(tx, id, userId)
      requireVersion(version, expected)
      const saved: History.Event = {
        expenseId: id,
        groupId: bill.groupId,
        performedBy: userId,
        action: "deleted",
        // A group note is broadcast to everyone. Omit the details if they
        // would repeat a version that a returning member cannot see.
        hideDetails:
          !!bill.groupId &&
          (await History.hasVisibilityGap(
            tx,
            bill.groupId,
            bill.createdAt,
            bill.updatedAt
          )),
        version: version + 1,
        snapshot: prior,
      }
      await History.record(tx, saved, prior)
      await tx.delete(splitExpenses).where(eq(splitExpenses.id, id))
      if (!bill.groupId)
        await Relationships.requireClosedBalances(tx, involved(prior))
      return { event: saved, receiptKey: bill.receiptKey }
    })
    if (receiptKey) await MediaService.discard(receiptKey)
    await this.announce(event, event.snapshot)
  }

  async details(id: string, userId: string) {
    const { participants, historyCount, ...expense } = await db.transaction(
      async (tx) => {
        if (!(await canViewSplitExpense(id, userId, tx)))
          throw new HttpError(404, "Split not found")
        const bill = await loadExpense(id, tx)
        const { rows: provisionalContacts } = await tx.execute(
          sql`SELECT invitee_id AS "userId",status FROM "provisionalEntries" WHERE kind='expense' AND entry_id=${id} AND status<>'accepted'`
        )
        return {
          ...bill,
          provisionalContacts,
          historyCount: await History.historyCount(tx, id, userId),
        }
      },
      { isolationLevel: "repeatable read", accessMode: "read only" }
    )
    const [people, [group], { rows }] = await Promise.all([
      getPeople([
        ...participants.map((p) => p.userId),
        expense.paidBy,
        expense.createdBy,
      ]),
      db
        .select({
          name: sql<string>`COALESCE((SELECT group_info->>'name' FROM ${groupDepartures}
          WHERE group_id = ${groups.id} AND user_id = ${userId} AND rejoined_at IS NULL), ${groups.name})`,
        })
        .from(groups)
        .where(eq(groups.id, expense.groupId ?? sql`NULL`)),
      db.execute(sql`SELECT name FROM category WHERE id = ${expense.category}`),
    ])
    const nameOf = (person: string) => people.get(person)?.name ?? "Someone"
    return {
      id: expense.id,
      description: expense.description,
      totalAmount: Number(expense.totalAmount),
      categoryId: expense.category,
      category: (rows[0]?.name as string | undefined) ?? null,
      groupId: expense.groupId,
      groupName: group?.name ?? null,
      splitType: expense.splitType,
      expenseDate: expense.expenseDate,
      paidBy: expense.paidBy,
      paidByName: nameOf(expense.paidBy),
      createdBy: expense.createdBy,
      createdByName: nameOf(expense.createdBy),
      createdAt: expense.createdAt,
      updatedAt: expense.updatedAt,
      canEdit: canChange(expense, userId),
      receipt: expense.receiptKey
        ? {
            url: await MediaService.getPresignedUrl(expense.receiptKey),
            type: expense.receiptType,
          }
        : null,
      version: canChange(expense, userId) ? expense.version || 1 : historyCount,
      provisionalContacts: expense.provisionalContacts,
      historyCount,
      participants: participants.map((p) => ({
        userId: p.userId,
        name: nameOf(p.userId),
        firstName: people.get(p.userId)?.firstName ?? "",
        lastName: people.get(p.userId)?.lastName ?? "",
        profilePicture: people.get(p.userId)?.profilePicture ?? null,
        isPayer: p.userId === expense.paidBy,
        amountOwed: Number(p.amountOwed),
        value: p.splitValue === null ? null : Number(p.splitValue),
      })),
    }
  }

  /**
   * Expenses and payments in one list, newest first: a group's, the ones shared
   * with one friend, or all of a person's own.
   */
  async listEntries(filter: EntryFilter): Promise<Entry[]> {
    const { userId, groupId, friendId, search, limit, offset } = filter
    const inExpense = (id: string) => sql`(x.paid_by = ${id} OR EXISTS (
      SELECT 1 FROM "splitExpenseParticipants" p
      WHERE p.split_expense_id = x.id AND p.user_id = ${id}))`
    const inPayment = (id: string) =>
      sql`(s.payer_id = ${id} OR s.payee_id = ${id})`

    const expenseScope: SQL[] = [
      Direct.visibleDirectEntry(userId, "expense", sql`x.id`),
    ]
    const paymentScope: SQL[] = [
      sql`(s.group_id IS NOT NULL OR ${Direct.visibleDirectEntry(userId, "payment", sql`s.batch_id`)})`,
    ]
    if (groupId) {
      expenseScope.push(
        sql`x.group_id = ${groupId} AND ${visibleExpense(userId, sql`x`)}`
      )
      paymentScope.push(
        sql`s.group_id = ${groupId} AND ${duringMembership(userId, sql`s.group_id`, sql`s.settled_at`)}`
      )
    } else {
      expenseScope.push(inExpense(userId))
      paymentScope.push(inPayment(userId))
    }
    if (friendId) {
      expenseScope.push(inExpense(friendId))
      paymentScope.push(inPayment(friendId))
    }
    const like = search?.trim() ? containing(search) : null

    const { rows } = await db.execute(sql`
      SELECT entry.*, COALESCE(past.group_info->>'name', g.name) AS "groupName", c.name AS category,
             TRIM(payer."firstName" || ' ' || payer."lastName") AS "paidByName",
             TRIM(payee."firstName" || ' ' || payee."lastName") AS "paidToName"
      FROM (
        SELECT 'expense' AS kind, x.id, x.group_id AS "groupId", x.description,
               x.total_amount::float8 AS amount, x.category AS "categoryId",
               x.expense_date AS date, x.created_at AS "createdAt",
               x.split_type AS "splitType", x.paid_by AS "paidBy",
               NULL::uuid AS "paidTo", NULL::uuid AS "batchId", false AS "canUndo",
               COALESCE((SELECT SUM(p.amount_owed) FROM "splitExpenseParticipants" p
                 WHERE p.split_expense_id = x.id AND p.user_id = ${userId}), 0)::float8 AS "yourShare",
               ${
                 friendId
                   ? sql`COALESCE((SELECT SUM(p.amount_owed) FROM "splitExpenseParticipants" p
                       WHERE p.split_expense_id = x.id AND p.user_id = ${friendId}), 0)::float8`
                   : sql`NULL::float8`
               } AS "theirShare"
        FROM "splitExpenses" x WHERE ${sql.join(expenseScope, sql` AND `)}
        UNION ALL
        SELECT 'payment', s.id, s.group_id, s.note, s.amount::float8, NULL,
               s.settled_at, s.settled_at, NULL, s.payer_id, s.payee_id, s.batch_id, NOT EXISTS (SELECT 1 FROM settlements other WHERE other.batch_id = s.batch_id AND ${lockedPayment(sql`other`)}), 0, NULL
        FROM settlements s WHERE ${sql.join(paymentScope, sql` AND `)}
      ) entry
      JOIN users payer ON payer.id = entry."paidBy"
      LEFT JOIN users payee ON payee.id = entry."paidTo"
      LEFT JOIN groups g ON g.id = entry."groupId"
      LEFT JOIN "groupDepartures" past ON past.group_id = g.id AND past.user_id = ${userId} AND past.rejoined_at IS NULL
      LEFT JOIN category c ON c.id = entry."categoryId"
      WHERE ${
        like
          ? sql`(entry.description ILIKE ${like}
              OR payer."firstName" || ' ' || payer."lastName" ILIKE ${like}
              OR payee."firstName" || ' ' || payee."lastName" ILIKE ${like})`
          : sql`TRUE`
      }
      ORDER BY entry.date DESC, entry."createdAt" DESC, entry.id
      LIMIT ${limit} OFFSET ${offset}
    `)
    return (rows as any[]).map(({ createdAt, ...row }) => ({
      ...row,
      // When it was added, which is where it sits in a chat with a friend.
      addedAt: createdAt,
      // What an expense did to your balance: lent above zero, borrowed below.
      yourEffect:
        row.kind === "payment"
          ? 0
          : toRupees(
              toPaise(row.paidBy === userId ? row.amount : 0) -
                toPaise(row.yourShare)
            ),
    }))
  }

  /** The newest entry of each group, for the groups list. */
  async latestByGroup(groupIds: string[], userId: string) {
    const { rows } = await db.execute(sql`
      SELECT DISTINCT ON (entry."groupId") entry.* FROM (
        SELECT 'expense' AS kind, group_id AS "groupId", description,
               total_amount::float8 AS amount, paid_by AS "paidBy",
               expense_date AS date, created_at AS at
        FROM "splitExpenses" x WHERE ${inArray(sql`group_id`, groupIds)} AND ${visibleExpense(userId, sql`x`)}
        UNION ALL
        SELECT 'payment', group_id, note, amount::float8, payer_id, settled_at, settled_at
        FROM settlements s WHERE ${inArray(sql`group_id`, groupIds)} AND ${duringMembership(userId, sql`s.group_id`, sql`s.settled_at`)}
      ) entry ORDER BY entry."groupId", entry.date DESC, entry.at DESC
    `)
    return new Map(
      (rows as any[]).map(({ at, ...row }) => [row.groupId as string, row])
    )
  }

  // ---- Payments ----------------------------------------------------------

  /**
   * Records that money changed hands between two people. Without a group it
   * covers everything between them; the direction follows from who owes.
   */
  async settle(
    userId: string,
    {
      friendId,
      groupId,
      amount,
      note,
    }: {
      friendId: string
      groupId?: string | null // null: only what is outside groups
      amount?: number
      note?: string
    }
  ) {
    const batchId = crypto.randomUUID()
    const payments = await db.transaction(async (tx) => {
      await Direct.lockDirectLedger(tx)
      // Two taps, or both people tapping at once, must not pay twice.
      const pair = [userId, friendId].sort().join("|")
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${pair}, 0))`
      )
      // Lock shared groups in a consistent order before computing payments.
      await tx.execute(sql`SELECT g.id FROM groups g
        JOIN "groupMembers" a ON a."groupId"=g.id AND a."userId"=${userId}
        JOIN "groupMembers" b ON b."groupId"=g.id AND b."userId"=${friendId}
        ORDER BY g.id FOR UPDATE OF g`)
      const parts = (
        (await getPositions(userId, tx)).get(friendId) ?? []
      ).filter((part) => groupId === undefined || part.groupId === groupId)
      if (parts.length === 0) throw new HttpError(400, "Nothing to settle")

      const paying = this.allocate(parts, amount)
      const saved = await tx
        .insert(settlements)
        .values(
          paying.map(({ groupId, paise }) => ({
            batchId,
            settledAt: sql`clock_timestamp()`,
            groupId,
            createdBy: userId,
            payerId: paise > 0 ? friendId : userId,
            payeeId: paise > 0 ? userId : friendId,
            amount: toRupees(Math.abs(paise)).toFixed(2),
            note: note || null,
          }))
        )
        .returning()
      if (saved.some((p) => !p.groupId))
        await Direct.recordPayment(tx, batchId, userId, friendId)
      return saved
    })

    await this.announcePayments("created", userId, payments)
    return {
      batchId,
      payments: payments.map((p) => ({
        id: p.id,
        groupId: p.groupId,
        payerId: p.payerId,
        payeeId: p.payeeId,
        amount: Number(p.amount),
      })),
    }
  }

  /** Takes back a settle-up. Either of the two people can. */
  async undoSettle(batchId: string, userId: string) {
    const removed = await db.transaction(async (tx) => {
      await Direct.lockDirectLedger(tx)
      const directVisible = await Direct.canSeeEntry(
        tx,
        userId,
        "payment",
        batchId
      )
      const payments = await tx
        .select()
        .from(settlements)
        .where(
          and(
            eq(settlements.batchId, batchId),
            directVisible ? undefined : sql`${settlements.groupId} IS NOT NULL`
          )
        )
        .for("update")
      if (
        payments.length === 0 ||
        payments.some((p) => p.payerId !== userId && p.payeeId !== userId)
      ) {
        throw new HttpError(404, "Payment not found")
      }
      const groupIds = [
        ...new Set(payments.flatMap((p) => (p.groupId ? [p.groupId] : []))),
      ].sort()
      for (const id of groupIds) await lockGroup(tx, id, userId)
      const [locked] = await tx
        .select({ id: settlements.id })
        .from(settlements)
        .where(
          and(
            inArray(
              settlements.id,
              payments.map((p) => p.id)
            ),
            lockedPayment(sql`${settlements}`)
          )
        )
        .limit(1)
      if (locked)
        throw new HttpError(
          403,
          "This payment is part of a former member’s history"
        )
      await tx.delete(settlements).where(
        inArray(
          settlements.id,
          payments.map((p) => p.id)
        )
      )
      await Relationships.requireClosedBalances(
        tx,
        payments.flatMap((p) => [p.payerId, p.payeeId])
      )
      return payments
    })
    await this.announcePayments("deleted", userId, removed)
  }

  /** Nudges someone who owes you, at most once a day. */
  async remind(userId: string, friendId: string) {
    await Relationships.requireAvailable(db, userId, friendId)
    const parts = (await getPositions(userId)).get(friendId) ?? []
    const { rows } =
      await db.execute(sql`SELECT 1 FROM "provisionalEntries" i JOIN users u ON u.id=i.invitee_id
      WHERE i.inviter_id=${userId} AND i.invitee_id=${friendId} AND i.status='pending' AND NOT u."isPlaceholder" LIMIT 1`)
    if (rows.length && parts.some((p) => !p.groupId))
      throw new HttpError(
        403,
        "Wait for the invitation to be accepted before reminding them"
      )
    const owed = sumParts(parts)
    if (owed <= 0) throw new HttpError(400, "They don't owe you anything")

    const [recent] = await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, friendId),
          eq(notifications.type, "reminder"),
          gt(notifications.createdAt, sql`now() - interval '24 hours'`),
          sql`${notifications.data}::jsonb ->> 'senderId' = ${userId}`
        )
      )
      .limit(1)
    if (recent) throw new HttpError(429, "You already reminded them today")

    const people = await getPeople([userId, friendId])
    const me = people.get(userId)!.name
    const friend = people.get(friendId)!
    await Relationships.requireAvailable(db, userId, friendId)
    await db.transaction(async (tx) => {
      const reserved = await tx
        .insert(reminderCooldowns)
        .values({ senderId: userId, recipientId: friendId })
        .onConflictDoUpdate({
          target: [reminderCooldowns.senderId, reminderCooldowns.recipientId],
          set: { sentAt: sql`now()` },
          setWhere: sql`${reminderCooldowns.sentAt} <= now() - interval '24 hours'`,
        })
        .returning({ at: reminderCooldowns.sentAt })
      if (!reserved.length)
        throw new HttpError(429, "You already reminded them today")
      await enqueue(
        tx,
        friendId,
        "Payment reminder",
        `You owe ${me} ${formatRupees(owed)}`,
        { type: "reminder", senderId: userId },
        "reminder"
      )
    })
    // People who haven't joined yet have no phone to ping.
    if (friend.isPlaceholder && friend.email) {
      await sendReminderEmail({
        email: friend.email,
        fromName: me,
        amount: formatRupees(owed),
        appUrl: APP_URL(),
      }).catch((error) => logError("Reminder email failed", error))
    }
    return { amount: toRupees(owed) }
  }

  // ---- Helpers -----------------------------------------------------------

  /** Which parts a payment covers. Paying in full clears both directions. */
  private allocate(parts: Part[], amount?: number): Part[] {
    const net = sumParts(parts)
    const paise = amount === undefined ? Math.abs(net) : toPaise(amount)
    if (paise > Math.abs(net)) {
      throw new HttpError(400, "That's more than what is owed")
    }
    if (paise === Math.abs(net)) return parts

    const sign = Math.sign(net)
    const paying: Part[] = []
    let left = paise
    const sameWay = parts
      .filter((part) => Math.sign(part.paise) === sign)
      .sort((a, b) => Math.abs(b.paise) - Math.abs(a.paise))
    for (const part of sameWay) {
      if (left === 0) break
      const take = Math.min(left, Math.abs(part.paise))
      paying.push({ ...part, paise: sign * take })
      left -= take
    }
    return paying
  }

  /** Checks a split and works out each person's share, in paise. */
  private check(
    userId: string,
    groupId: string | null,
    { participants, paidBy, splitType, totalAmount }: SplitInput
  ) {
    const ids = participants.map((p) => p.userId)
    if (new Set(ids).size !== ids.length) {
      throw new HttpError(400, "A person is listed more than once")
    }
    // Group splits stay inside the group; other splits must involve you.
    if (!groupId && paidBy !== userId && !ids.includes(userId))
      throw new HttpError(403, "Not allowed")

    const shares = computeShares(
      splitType,
      toPaise(totalAmount),
      participants.map((p) => Number(p.value ?? 0))
    )
    if (!ids.some((id, i) => id !== paidBy && shares[i] > 0)) {
      throw new HttpError(400, "Split it with at least one other person")
    }
    return shares
  }

  /**
   * A share counts in each person's own budget, so a friend's split can use one
   * up too. Runs on its own, so saving doesn't wait for a reminder.
   */
  private async checkBudgets(
    verb: "added" | "edited",
    userId: string,
    expense: typeof splitExpenses.$inferSelect,
    { participants }: SplitInput,
    shares: number[]
  ) {
    try {
      const name = await getName(userId)
      for (const [i, person] of participants.entries()) {
        if (
          !shares[i] ||
          !(await Direct.canSeeEntry(db, person.userId, "expense", expense.id))
        )
          continue
        await BudgetService.check(person.userId, {
          categories: [expense.category],
          dates: [expense.expenseDate ?? undefined],
          cause:
            person.userId === userId
              ? undefined
              : `${name} ${verb} ${expense.description}. Your share is ${formatRupees(shares[i])}.`,
        })
      }
    } catch (error) {
      logError("Budget reminders failed", error)
    }
  }

  private async learn(userId: string, input: SplitInput) {
    if (input.categoryPicked && input.category) {
      await CategoryService.remember(userId, input.description, input.category)
    }
  }

  private columns(input: SplitInput) {
    return {
      description: input.description.trim(),
      totalAmount: toRupees(toPaise(input.totalAmount)).toFixed(2),
      category: input.category || null,
      paidBy: input.paidBy,
      splitType: input.splitType,
      expenseDate: input.expenseDate || new Date().toISOString(),
    }
  }

  private async checkRoster(
    tx: Executor,
    groupId: string,
    memberIds: string[],
    input: SplitInput,
    originalDate?: string
  ) {
    const people = [input.paidBy, ...input.participants.map((p) => p.userId)]
    if (people.some((id) => !memberIds.includes(id)))
      throw new HttpError(403, "Only current group members can be included")
    if (originalDate) {
      const [past] = await tx
        .select({ id: groupDepartures.userId })
        .from(groupDepartures)
        .where(
          and(
            eq(groupDepartures.groupId, groupId),
            inArray(groupDepartures.userId, people),
            gt(groupDepartures.rejoinedAt, originalDate)
          )
        )
        .limit(1)
      if (past)
        throw new HttpError(
          403,
          "Create a new split to include a returning member"
        )
    }
  }

  private shareRows(
    splitExpenseId: string,
    { participants, splitType, paidBy }: SplitInput,
    shares: number[]
  ) {
    return participants.map(({ userId, value }, i) => ({
      splitExpenseId,
      userId,
      amountOwed: toRupees(shares[i]).toFixed(2),
      splitValue: splitType === "equal" ? null : Number(value ?? 0).toFixed(2),
      isPayer: userId === paidBy,
    }))
  }

  private async announce(event: History.Event, prior?: ExpenseSnapshot) {
    const { action, groupId, expenseId, performedBy, snapshot: s } = event
    if (!performedBy) return
    const name = await getName(performedBy)
    const type = action === "created" ? "split_expense" : "expense_" + action
    await Promise.all(
      History.notifications(event, name, prior).map(
        async ({ id, title, body }) => {
          if (
            !groupId &&
            (!(await Direct.canSeeEntry(db, id, "expense", expenseId)) ||
              (await Relationships.hasBlock(db, performedBy, id)))
          )
            return
          return notify(
            id,
            title,
            body,
            { type, splitExpenseId: expenseId },
            type
          )
        }
      )
    )
    if (groupId) {
      const verb =
        action === "created"
          ? "Added"
          : action === "updated"
            ? "Edited"
            : "Deleted"
      await GroupChatService.addNote(
        groupId,
        performedBy,
        action === "created" ? "expense_added" : type,
        event.hideDetails
          ? "Deleted an expense"
          : `${verb} ${s.description} (${formatRupees(toPaise(s.totalAmount))})`,
        event.hideDetails
          ? undefined
          : {
              splitExpenseId: expenseId,
              amount: s.totalAmount,
              description: s.description,
              paidBy: s.paidBy,
            }
      )
    }
  }

  private async announcePayments(
    what: "created" | "deleted",
    userId: string,
    payments: (typeof settlements.$inferSelect)[]
  ) {
    const people = await getPeople(
      payments.flatMap((p) => [p.payerId, p.payeeId])
    )
    const nameOf = (id: string) => people.get(id)?.name ?? "Someone"
    const describe = (p: (typeof payments)[number]) =>
      `${nameOf(p.payerId)} paid ${nameOf(p.payeeId)} ${formatRupees(toPaise(p.amount))}`

    for (const payment of payments) {
      const text =
        what === "created"
          ? describe(payment)
          : `Removed a payment: ${describe(payment)}`
      await ActivityService.log({
        userId,
        groupId: payment.groupId,
        audience: [payment.payerId, payment.payeeId],
        action: `settlement_${what}`,
        description: text,
        metadata: {
          batchId: payment.batchId,
          payerId: payment.payerId,
          payeeId: payment.payeeId,
          amount: Number(payment.amount),
        },
      })
      if (payment.groupId) {
        await GroupChatService.addNote(
          payment.groupId,
          userId,
          "settlement",
          text
        )
      }
    }

    // One ping for the whole settle-up, with what it came to overall.
    const friendId =
      payments[0].payerId === userId ? payments[0].payeeId : payments[0].payerId
    const visible = await Direct.canSeeEntry(
      db,
      friendId,
      "payment",
      payments[0].batchId
    )
    const delivered = payments.filter((p) => p.groupId || visible)
    if (!delivered.length) return
    const total = delivered.reduce(
      (sum, p) => sum + (p.payerId === userId ? 1 : -1) * toPaise(p.amount),
      0
    )
    const me = nameOf(userId)
    await notify(
      friendId,
      what === "created" ? "Settled up" : "Payment removed",
      what === "deleted"
        ? `${me} removed a payment of ${formatRupees(total)}`
        : total > 0
          ? `${me} paid you ${formatRupees(total)}`
          : total < 0
            ? `${me} recorded your payment of ${formatRupees(total)}`
            : `You and ${me} are even`,
      { type: "settlement", friendId: userId },
      "settlement"
    )
  }

  /** Emails anyone in the split who hasn't joined Trakio yet. */
  private async inviteNewPeople(
    userId: string,
    description: string,
    ids: string[]
  ) {
    const invited = await db
      .select({ email: users.email })
      .from(users)
      .where(and(inArray(users.id, ids), eq(users.isPlaceholder, true)))
    if (invited.length === 0) return
    const inviterName = await getName(userId)
    for (const { email } of invited) {
      await sendSplitInviteEmail({
        email,
        inviterName,
        description,
        appUrl: APP_URL(),
      })
    }
  }
}

export default new SplitService()
