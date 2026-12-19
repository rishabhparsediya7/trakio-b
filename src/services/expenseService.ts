import { and, asc, eq, sql } from "drizzle-orm"
import { db } from "../db"
import { expenses, paymentMethod } from "../db/schema"
import { HttpError } from "../utils/http"
import { at, monthStart, now } from "../utils/time"
import BudgetService from "./budgetService"
import CategoryService, { categoryOrder } from "./categoryService"
import { spending } from "./spending"

export interface ExpenseInput {
  amount: number
  description: string
  category?: number | string | null
  /** The person chose the category, rather than leaving the guess. */
  categoryPicked?: boolean
  expenseDate?: string
  paymentMethod?: number | string | null
}

export interface ExpenseFilter {
  filter?: string
  month?: number
  year?: number
  startDate?: string
  endDate?: string
  categoryId?: string
  paymentMethodId?: string
  source?: string
  sortBy?: string
  sortOrder?: string
  limit: number
  offset: number
}

const toRow = (input: Partial<ExpenseInput>) => ({
  amount:
    input.amount === undefined ? undefined : Number(input.amount).toFixed(2),
  description: input.description,
  categoryId:
    input.category === undefined ? undefined : Number(input.category) || null,
  expenseDate: input.expenseDate,
  paymentMethodId:
    input.paymentMethod === undefined
      ? undefined
      : Number(input.paymentMethod) || null,
})

// Use the same half-open interval for summaries, paged lists and PDF exports.
const withinMonth = (start: ReturnType<typeof monthStart>) =>
  sql`s."expenseDate" >= ${start.toISOString()} AND s."expenseDate" < ${start.add(1, "month").toISOString()}`

const dateRange = ({ filter, startDate, endDate }: ExpenseFilter) => {
  const today = now()
  switch (filter) {
    case "today":
      return [today.startOf("day"), today.endOf("day")]
    case "week":
      return [today.startOf("isoWeek"), today.endOf("isoWeek")]
    case "year":
      return [today.startOf("year"), today.endOf("year")]
    case "custom": {
      const from = at(startDate ?? "")
      const to = at(endDate ?? "")
      if (!from.isValid() || !to.isValid()) {
        throw new HttpError(400, "Pick a start and an end date")
      }
      return [from.startOf("day"), to.endOf("day")]
    }
    default:
      return [at(new Date(0).toISOString()), today.endOf("day")]
  }
}

const periodFilter = (options: ExpenseFilter) => {
  if (options.filter === "month")
    return withinMonth(monthStart(options.month, options.year))
  const [from, to] = dateRange(options)
  return sql`s."expenseDate" BETWEEN ${from.toISOString()} AND ${to.toISOString()}`
}

class ExpenseService {
  async add(userId: string, inputs: ExpenseInput[]) {
    const rows = await Promise.all(
      inputs.map(async (input) => ({
        ...toRow(input),
        amount: Number(input.amount).toFixed(2),
        categoryId:
          Number(input.category) ||
          (await CategoryService.resolve(userId, input.description)),
        userId,
      }))
    )
    const added = await db.insert(expenses).values(rows).returning()
    for (const input of inputs) await this.learn(userId, input)
    this.checkBudget(userId, added)
    return added
  }

  async update(id: string, userId: string, input: Partial<ExpenseInput>) {
    const [updated] = await db
      .update(expenses)
      .set({ ...toRow(input), updatedAt: new Date().toISOString() })
      .where(and(eq(expenses.id, id), eq(expenses.userId, userId)))
      .returning()
    if (!updated) throw new HttpError(404, "Expense not found")
    await this.learn(userId, {
      ...input,
      description: updated.description ?? undefined,
    })
    this.checkBudget(userId, [updated])
    return updated
  }

  /** Runs on its own, so saving doesn't wait for a reminder. */
  private checkBudget(userId: string, saved: (typeof expenses.$inferSelect)[]) {
    BudgetService.check(userId, {
      categories: saved.map((expense) => expense.categoryId),
      dates: saved.map((expense) => expense.expenseDate ?? undefined),
    })
  }

  private async learn(userId: string, input: Partial<ExpenseInput>) {
    const { categoryPicked, category, description } = input
    if (categoryPicked && Number(category) && description) {
      await CategoryService.remember(userId, description, Number(category))
    }
  }

  async remove(id: string, userId: string) {
    const deleted = await db
      .delete(expenses)
      .where(and(eq(expenses.id, id), eq(expenses.userId, userId)))
      .returning({ id: expenses.id })
    if (deleted.length === 0) throw new HttpError(404, "Expense not found")
  }

  async list(userId: string, options: ExpenseFilter) {
    const { source, categoryId, paymentMethodId } = options
    const where = sql.join(
      [
        periodFilter(options),
        ...(source === "personal" || source === "split"
          ? [sql`s.kind = ${source}`]
          : []),
        ...(Number(categoryId)
          ? [sql`s."categoryId" = ${Number(categoryId)}`]
          : categoryId === "0" // what the summary calls Uncategorised
            ? [sql`s."categoryId" IS NULL`]
            : []),
        ...(Number(paymentMethodId)
          ? [sql`s."paymentMethodId" = ${Number(paymentMethodId)}`]
          : []),
      ],
      sql` AND `
    )
    const column =
      options.sortBy === "amount"
        ? sql`s.amount`
        : options.sortBy === "createdAt"
          ? sql`s."createdAt"`
          : sql`s."expenseDate"`
    const order =
      options.sortOrder?.toLowerCase() === "asc" ? sql`ASC` : sql`DESC`

    const [{ rows }, { rows: totals }] = await Promise.all([
      db.execute(sql`
        SELECT s.*, c.name AS category, pm.name AS "paymentMethod", COALESCE(past.group_info->>'name', g.name) AS "groupName"
        FROM ${spending(userId)} s
        LEFT JOIN category c ON c.id = s."categoryId"
        LEFT JOIN "paymentMethod" pm ON pm.id = s."paymentMethodId"
        LEFT JOIN groups g ON g.id = s."groupId"
        LEFT JOIN "groupDepartures" past ON past.group_id = g.id AND past.user_id = ${userId} AND past.rejoined_at IS NULL
        WHERE ${where}
        ORDER BY ${column} ${order}, s."createdAt" DESC, s.id, s.kind
        LIMIT ${options.limit} OFFSET ${options.offset}
      `),
      db.execute(sql`
        SELECT COALESCE(SUM(s.amount), 0) AS total, COUNT(*)::int AS count
        FROM ${spending(userId)} s WHERE ${where}
      `),
    ])
    return {
      expenses: rows as any[],
      total: String(totals[0].total),
      count: Number(totals[0].count),
    }
  }

  /** One month of money: plan, spending, what's left, categories and latest. */
  async summary(userId: string, month?: number, year?: number) {
    const start = monthStart(month, year)
    const before = start.subtract(1, "month")
    const isCurrentMonth = start.isSame(now(), "month")

    const [plan, limits, reminders, { rows: totals }, { rows: recent }] =
      await Promise.all([
        BudgetService.planFor(userId, start.month() + 1, start.year()),
        BudgetService.limitsOf(userId, start.add(1, "month").toISOString()),
        BudgetService.remindersOn(userId),
        db.execute(sql`
          WITH spent AS (
            SELECT COALESCE(c.id, 0) AS id, SUM(s.amount) AS total,
                   SUM(s.amount) FILTER (WHERE s.kind = 'personal') AS personal,
                   SUM(s.amount) FILTER (WHERE s.kind = 'split') AS split
            FROM ${spending(userId)} s LEFT JOIN category c ON c.id = s."categoryId"
            WHERE ${withinMonth(start)} GROUP BY 1
          ), earlier AS (
            SELECT COALESCE(s."categoryId", 0) AS id, SUM(s.amount) AS total
            FROM ${spending(userId)} s WHERE ${withinMonth(before)} GROUP BY 1
          ), every AS (
            SELECT id, name FROM category UNION ALL SELECT 0, 'Uncategorised'
          )
          SELECT every.id AS "categoryId", every.name,
                 COALESCE(spent.personal, 0)::float8 AS personal,
                 COALESCE(spent.split, 0)::float8 AS "splitShare",
                 COALESCE(spent.total, 0)::float8 AS amount,
                 COALESCE(earlier.total, 0)::float8 AS "lastMonth",
                 COALESCE(ROUND(spent.total * 100 / NULLIF(SUM(spent.total) OVER (), 0), 2), 0)::float8 AS percentage
          FROM every LEFT JOIN spent ON spent.id = every.id
          LEFT JOIN earlier ON earlier.id = every.id
          WHERE every.id > 0 OR spent.total > 0
        `),
        db.execute(sql`
          SELECT s.*, c.name AS category, pm.name AS "paymentMethod", COALESCE(past.group_info->>'name', g.name) AS "groupName"
          FROM ${spending(userId)} s
          LEFT JOIN category c ON c.id = s."categoryId"
          LEFT JOIN "paymentMethod" pm ON pm.id = s."paymentMethodId"
          LEFT JOIN groups g ON g.id = s."groupId"
          LEFT JOIN "groupDepartures" past ON past.group_id = g.id AND past.user_id = ${userId} AND past.rejoined_at IS NULL
          WHERE ${withinMonth(start)}
          ORDER BY s."expenseDate" DESC, s."createdAt" DESC, s.id, s.kind LIMIT 5
        `),
      ])
    const place = (row: any) =>
      row.categoryId ? categoryOrder(row.name) : Infinity
    const categories = (totals as any[])
      .map((row) => ({ ...row, limit: limits.get(row.categoryId) ?? null }))
      .sort((a, b) => place(a) - place(b))
    const add = (key: "personal" | "splitShare") =>
      categories.reduce((sum, c) => sum + Math.round(c[key] * 100), 0)
    const personal = add("personal")
    const splitShare = add("splitShare")
    const { income, budget } = plan
    const spent = (personal + splitShare) / 100
    const round = (value: number) => Math.round(value * 100) / 100
    return {
      isCurrentMonth,
      month: start.month() + 1,
      year: start.year(),
      income,
      budget,
      reminders,
      personal: personal / 100,
      splitShare: splitShare / 100,
      spent,
      left: budget === null ? null : round(budget - spent),
      saved: round(income - spent),
      byCategory: categories,
      recent,
    }
  }

  /** The choices for a new expense, so the app doesn't keep its own copy. */
  async options() {
    const [categories, paymentMethods] = await Promise.all([
      CategoryService.list(),
      db.select().from(paymentMethod).orderBy(asc(paymentMethod.id)),
    ])
    return { categories, paymentMethods }
  }
}

export default new ExpenseService()
