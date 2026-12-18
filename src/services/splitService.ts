import { and, eq, gt, inArray, sql, SQL } from "drizzle-orm"
import crypto from "crypto"
import { db } from "../db"
import {
  groups,
  notifications,
  settlements,
  splitExpenseParticipants,
  splitExpenses,
  users,
} from "../db/schema"
import { sendPushNotification } from "../firebaseAdmin"
import { areGroupMembers } from "../utils/access"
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
import ActivityService from "./activityService"
import { Executor, getPositions, Part, sumParts } from "./balanceService"
import BudgetService from "./budgetService"
import CategoryService from "./categoryService"
import GroupChatService from "./groupChatService"
import { getName, getPeople } from "./peopleService"

interface SplitInput {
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
  batchId: string | null
  yourShare: number
  /** With a friend filter: their share of an expense. */
  theirShare: number | null
  yourEffect: number
  addedAt: string
}

const APP_URL = () => process.env.APP_INVITE_URL || "https://trakio.app"

const loadExpense = async (id: string) => {
  const [expense] = await db
    .select()
    .from(splitExpenses)
    .where(eq(splitExpenses.id, id))
  if (!expense) throw new HttpError(404, "Split not found")
  const participants = await db
    .select({
      userId: splitExpenseParticipants.userId,
      amountOwed: splitExpenseParticipants.amountOwed,
      splitValue: splitExpenseParticipants.splitValue,
    })
    .from(splitExpenseParticipants)
    .where(eq(splitExpenseParticipants.splitExpenseId, id))
  return { ...expense, participants }
}

const canChange = (
  expense: { createdBy: string; paidBy: string },
  userId: string
) => expense.createdBy === userId || expense.paidBy === userId

class SplitService {
  // ---- Expenses ----------------------------------------------------------

  async create(userId: string, groupId: string | null, input: SplitInput) {
    const shares = await this.check(userId, groupId, input)
    const category =
      input.category ||
      (await CategoryService.resolve(userId, input.description))
    const expense = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(splitExpenses)
        .values({ ...this.columns(input), category, createdBy: userId, groupId })
        .returning()
      await this.saveShares(tx, created.id, input, shares)
      return created
    })

    await this.learn(userId, input)
    const ids = input.participants.map((p) => p.userId)
    await this.announce("created", userId, expense, ids)
    this.checkBudgets("added", userId, expense, input, shares)
    this.inviteNewPeople(userId, input.description, ids).catch((error) =>
      console.error("Invite emails failed:", error)
    )
    return this.details(expense.id, userId)
  }

  async update(id: string, userId: string, input: SplitInput) {
    const before = await loadExpense(id)
    if (!canChange(before, userId)) throw new HttpError(403, "Not allowed")
    const shares = await this.check(userId, before.groupId, input)

    const expense = await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(splitExpenses)
        .set({ ...this.columns(input), updatedAt: new Date().toISOString() })
        .where(eq(splitExpenses.id, id))
        .returning()
      await tx
        .delete(splitExpenseParticipants)
        .where(eq(splitExpenseParticipants.splitExpenseId, id))
      await this.saveShares(tx, id, input, shares)
      return updated
    })

    await this.learn(userId, input)
    await this.announce("updated", userId, expense, [
      ...before.participants.map((p) => p.userId),
      before.paidBy,
      ...input.participants.map((p) => p.userId),
    ])
    this.checkBudgets("edited", userId, expense, input, shares)
    return this.details(id, userId)
  }

  /** Payments stay: they are real money, so the balance simply shifts back. */
  async remove(id: string, userId: string) {
    const expense = await loadExpense(id)
    if (!canChange(expense, userId)) throw new HttpError(403, "Not allowed")
    await db.delete(splitExpenses).where(eq(splitExpenses.id, id))
    await this.announce(
      "deleted",
      userId,
      expense,
      expense.participants.map((p) => p.userId)
    )
  }

  async details(id: string, userId: string) {
    const { participants, ...expense } = await loadExpense(id)
    const [people, [group], { rows }] = await Promise.all([
      getPeople([
        ...participants.map((p) => p.userId),
        expense.paidBy,
        expense.createdBy,
      ]),
      db
        .select({ name: groups.name })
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

    const expenseScope: SQL[] = []
    const paymentScope: SQL[] = []
    if (groupId) {
      expenseScope.push(sql`x.group_id = ${groupId}`)
      paymentScope.push(sql`s.group_id = ${groupId}`)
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
      SELECT entry.*, g.name AS "groupName", c.name AS category,
             TRIM(payer."firstName" || ' ' || payer."lastName") AS "paidByName",
             TRIM(payee."firstName" || ' ' || payee."lastName") AS "paidToName"
      FROM (
        SELECT 'expense' AS kind, x.id, x.group_id AS "groupId", x.description,
               x.total_amount::float8 AS amount, x.category AS "categoryId",
               x.expense_date AS date, x.created_at AS "createdAt",
               x.split_type AS "splitType", x.paid_by AS "paidBy",
               NULL::uuid AS "paidTo", NULL::uuid AS "batchId",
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
               s.settled_at, s.settled_at, NULL, s.payer_id, s.payee_id, s.batch_id, 0, NULL
        FROM settlements s WHERE ${sql.join(paymentScope, sql` AND `)}
      ) entry
      JOIN users payer ON payer.id = entry."paidBy"
      LEFT JOIN users payee ON payee.id = entry."paidTo"
      LEFT JOIN groups g ON g.id = entry."groupId"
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
  async latestByGroup(groupIds: string[]) {
    const { rows } = await db.execute(sql`
      SELECT DISTINCT ON (entry."groupId") entry.* FROM (
        SELECT 'expense' AS kind, group_id AS "groupId", description,
               total_amount::float8 AS amount, paid_by AS "paidBy",
               expense_date AS date, created_at AS at
        FROM "splitExpenses" WHERE ${inArray(sql`group_id`, groupIds)}
        UNION ALL
        SELECT 'payment', group_id, note, amount::float8, payer_id, settled_at, settled_at
        FROM settlements WHERE ${inArray(sql`group_id`, groupIds)}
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
      // Two taps, or both people tapping at once, must not pay twice.
      const pair = [userId, friendId].sort().join("|")
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${pair}, 0))`
      )
      const parts = ((await getPositions(userId, tx)).get(friendId) ?? []).filter(
        (part) => groupId === undefined || part.groupId === groupId
      )
      if (parts.length === 0) throw new HttpError(400, "Nothing to settle")

      const paying = this.allocate(parts, amount)
      return tx
        .insert(settlements)
        .values(
          paying.map(({ groupId, paise }) => ({
            batchId,
            groupId,
            createdBy: userId,
            payerId: paise > 0 ? friendId : userId,
            payeeId: paise > 0 ? userId : friendId,
            amount: toRupees(Math.abs(paise)).toFixed(2),
            note: note || null,
          }))
        )
        .returning()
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
      const payments = await tx
        .select()
        .from(settlements)
        .where(eq(settlements.batchId, batchId))
        .for("update")
      if (
        payments.length === 0 ||
        payments.some((p) => p.payerId !== userId && p.payeeId !== userId)
      ) {
        throw new HttpError(404, "Payment not found")
      }
      await tx.delete(settlements).where(eq(settlements.batchId, batchId))
      return payments
    })
    await this.announcePayments("deleted", userId, removed)
  }

  /** Nudges someone who owes you, at most once a day. */
  async remind(userId: string, friendId: string) {
    const owed = sumParts((await getPositions(userId)).get(friendId))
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
    await sendPushNotification(
      friendId,
      "Payment reminder",
      `You owe ${me} ${formatRupees(owed)}`,
      { type: "reminder", senderId: userId },
      "reminder"
    )
    // People who haven't joined yet have no phone to ping.
    if (friend.isPlaceholder && friend.email) {
      await sendReminderEmail({
        email: friend.email,
        fromName: me,
        amount: formatRupees(owed),
        appUrl: APP_URL(),
      }).catch((error) => console.error("Reminder email failed:", error))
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
  private async check(
    userId: string,
    groupId: string | null,
    { participants, paidBy, splitType, totalAmount }: SplitInput
  ) {
    const ids = participants.map((p) => p.userId)
    if (new Set(ids).size !== ids.length) {
      throw new HttpError(400, "A person is listed more than once")
    }
    // Group splits stay inside the group; other splits must involve you.
    const allowed = groupId
      ? await areGroupMembers(groupId, [userId, paidBy, ...ids])
      : paidBy === userId || ids.includes(userId)
    if (!allowed) throw new HttpError(403, "Not allowed")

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
        if (!shares[i]) continue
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
      console.error("Budget reminders failed:", error)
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

  private async saveShares(
    ex: Executor,
    splitExpenseId: string,
    { participants, splitType, paidBy }: SplitInput,
    shares: number[]
  ) {
    await ex.insert(splitExpenseParticipants).values(
      participants.map(({ userId, value }, i) => ({
        splitExpenseId,
        userId,
        amountOwed: toRupees(shares[i]).toFixed(2),
        splitValue: splitType === "equal" ? null : String(value ?? 0),
        isPayer: userId === paidBy,
      }))
    )
  }

  /** Feed entry, push and group note for a change to an expense. */
  private async announce(
    what: "created" | "updated" | "deleted",
    userId: string,
    expense: {
      id: string
      groupId: string | null
      description: string
      totalAmount: string
      paidBy: string
    },
    participantIds: string[]
  ) {
    const name = await getName(userId)
    const amount = formatRupees(toPaise(expense.totalAmount))
    const verb = { created: "Added", updated: "Edited", deleted: "Deleted" }[what]
    const text = `${verb} ${expense.description} (${amount})`
    const everyone = [...participantIds, expense.paidBy, userId]
    const splitExpenseId = what === "deleted" ? null : expense.id

    await ActivityService.log({
      userId,
      groupId: expense.groupId,
      audience: everyone,
      splitExpenseId,
      action: `expense_${what}`,
      description: text,
      metadata: {
        description: expense.description,
        totalAmount: Number(expense.totalAmount),
        paidBy: expense.paidBy,
      },
      push: {
        to: everyone,
        title: expense.description,
        body: `${name} ${verb.toLowerCase()} ${expense.description} (${amount})`,
        type: what === "created" ? "split_expense" : `expense_${what}`,
        data: splitExpenseId ? { splitExpenseId } : {},
      },
    })
    if (expense.groupId) {
      const type = what === "created" ? "expense_added" : `expense_${what}`
      await GroupChatService.addNote(expense.groupId, userId, type, text, {
        splitExpenseId,
        amount: Number(expense.totalAmount),
        description: expense.description,
        paidBy: expense.paidBy,
      })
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
        await GroupChatService.addNote(payment.groupId, userId, "settlement", text)
      }
    }

    // One ping for the whole settle-up, with what it came to overall.
    const friendId =
      payments[0].payerId === userId ? payments[0].payeeId : payments[0].payerId
    const total = payments.reduce(
      (sum, p) => sum + (p.payerId === userId ? 1 : -1) * toPaise(p.amount),
      0
    )
    const me = nameOf(userId)
    await sendPushNotification(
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
      "settlement",
      { inbox: false }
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
