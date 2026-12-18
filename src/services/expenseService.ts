import { and, asc, eq, sql } from "drizzle-orm"
import dayjs from "dayjs"
import isoWeek from "dayjs/plugin/isoWeek"
import { db } from "../db"
import {
  expenses,
  paymentMethod,
  userFinancialSummary,
} from "../db/schema"
import { HttpError } from "../utils/http"
import CategoryService from "./categoryService"

dayjs.extend(isoWeek)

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

const dateRange = ({ filter, startDate, endDate }: ExpenseFilter) => {
  const now = dayjs()
  switch (filter) {
    case "today":
      return [now.startOf("day"), now.endOf("day")]
    case "week":
      return [now.startOf("isoWeek"), now.endOf("isoWeek")]
    case "month":
      return [now.startOf("month"), now.endOf("month")]
    case "year":
      return [now.startOf("year"), now.endOf("year")]
    case "custom": {
      const from = dayjs(startDate)
      const to = dayjs(endDate)
      if (!startDate || !endDate || !from.isValid() || !to.isValid()) {
        throw new HttpError(400, "Pick a start and an end date")
      }
      return [from.startOf("day"), to.endOf("day")]
    }
    default:
      return [dayjs(0), now.endOf("day")]
  }
}

/**
 * Everything a person spent: their own expenses and their share of splits. Both
 * lists and totals read from here so they always agree.
 */
const spending = (userId: string) => sql`(
  SELECT 'personal' AS kind, id, amount, description, "categoryId", "paymentMethodId",
         "expenseDate", "createdAt", NULL::uuid AS "groupId"
  FROM expenses WHERE "userId" = ${userId}
  UNION ALL
  SELECT 'split', e.id, p.amount_owed, e.description, e.category, NULL,
         e.expense_date, e.created_at, e.group_id
  FROM "splitExpenseParticipants" p JOIN "splitExpenses" e ON e.id = p.split_expense_id
  WHERE p.user_id = ${userId} AND p.amount_owed > 0
)`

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
    return updated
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
    const [from, to] = dateRange(options)
    const { source, categoryId, paymentMethodId } = options
    const where = sql.join(
      [
        sql`s."expenseDate" BETWEEN ${from.toISOString()} AND ${to.toISOString()}`,
        ...(source === "personal" || source === "split"
          ? [sql`s.kind = ${source}`]
          : []),
        ...(Number(categoryId)
          ? [sql`s."categoryId" = ${Number(categoryId)}`]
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
    const order = options.sortOrder?.toLowerCase() === "asc" ? sql`ASC` : sql`DESC`

    const [{ rows }, { rows: totals }] = await Promise.all([
      db.execute(sql`
        SELECT s.*, c.name AS category, pm.name AS "paymentMethod", g.name AS "groupName"
        FROM ${spending(userId)} s
        LEFT JOIN category c ON c.id = s."categoryId"
        LEFT JOIN "paymentMethod" pm ON pm.id = s."paymentMethodId"
        LEFT JOIN groups g ON g.id = s."groupId"
        WHERE ${where}
        ORDER BY ${column} ${order}, s."createdAt" DESC, s.id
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
    const start = dayjs()
      .year(year ?? dayjs().year())
      .month((month ?? dayjs().month() + 1) - 1)
      .startOf("month")
    const inMonth = sql`s."expenseDate" >= ${start.toISOString()}
      AND s."expenseDate" < ${start.add(1, "month").toISOString()}`

    const [[plan], { rows: categories }, { rows: recent }] = await Promise.all([
      db
        .select({
          income: userFinancialSummary.totalIncome,
          budget: userFinancialSummary.budget,
        })
        .from(userFinancialSummary)
        .where(
          and(
            eq(userFinancialSummary.userId, userId),
            eq(userFinancialSummary.month, start.month() + 1),
            eq(userFinancialSummary.year, start.year())
          )
        ),
      db.execute(sql`
        WITH spent AS (
          SELECT COALESCE(c.id, 0) AS id, SUM(s.amount) AS total,
                 SUM(s.amount) FILTER (WHERE s.kind = 'personal') AS personal,
                 SUM(s.amount) FILTER (WHERE s.kind = 'split') AS split
          FROM ${spending(userId)} s LEFT JOIN category c ON c.id = s."categoryId"
          WHERE ${inMonth} GROUP BY 1
        ), every AS (
          SELECT id, name FROM category UNION ALL SELECT 0, 'Uncategorised'
        )
        SELECT every.id AS "categoryId", every.name,
               COALESCE(spent.personal, 0)::float8 AS personal,
               COALESCE(spent.split, 0)::float8 AS "splitShare",
               COALESCE(spent.total, 0)::float8 AS amount,
               COALESCE(ROUND(spent.total * 100 / NULLIF(SUM(spent.total) OVER (), 0), 2), 0)::float8 AS percentage
        FROM every LEFT JOIN spent ON spent.id = every.id
        WHERE every.id > 0 OR spent.total > 0
        ORDER BY every.id = 0, every.id
      `),
      db.execute(sql`
        SELECT s.*, c.name AS category, pm.name AS "paymentMethod", g.name AS "groupName"
        FROM ${spending(userId)} s
        LEFT JOIN category c ON c.id = s."categoryId"
        LEFT JOIN "paymentMethod" pm ON pm.id = s."paymentMethodId"
        LEFT JOIN groups g ON g.id = s."groupId"
        ORDER BY s."expenseDate" DESC, s."createdAt" DESC LIMIT 5
      `),
    ])
    const add = (key: "personal" | "splitShare") =>
      (categories as any[]).reduce((sum, c) => sum + Math.round(c[key] * 100), 0)
    const personal = add("personal")
    const splitShare = add("splitShare")
    const income = Number(plan?.income ?? 0)
    const budget = plan?.budget == null ? null : Number(plan.budget)
    const spent = (personal + splitShare) / 100
    const round = (value: number) => Math.round(value * 100) / 100
    return {
      month: start.month() + 1,
      year: start.year(),
      income,
      budget,
      personal: personal / 100,
      splitShare: splitShare / 100,
      spent,
      left: budget === null ? null : round(budget - spent),
      saved: round(income - spent),
      byCategory: categories,
      recent,
    }
  }

  /** Sets this month's income, budget, or both. */
  async setPlan(
    userId: string,
    plan: {
      income?: number | null
      budget?: number | null
      month?: number
      year?: number
    }
  ) {
    const text = (value: number | null) =>
      value ? Number(value).toFixed(2) : null
    const values = {
      ...(plan.income !== undefined && {
        totalIncome: text(plan.income) ?? "0",
      }),
      ...(plan.budget !== undefined && { budget: text(plan.budget) }),
    }
    if (Object.keys(values).length === 0) {
      throw new HttpError(400, "Nothing to update")
    }
    await db
      .insert(userFinancialSummary)
      .values({
        userId,
        month: plan.month ?? dayjs().month() + 1,
        year: plan.year ?? dayjs().year(),
        ...values,
      })
      .onConflictDoUpdate({
        target: [
          userFinancialSummary.userId,
          userFinancialSummary.month,
          userFinancialSummary.year,
        ],
        set: values,
      })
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
