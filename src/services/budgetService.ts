import { and, desc, eq, sql } from "drizzle-orm"
import { db } from "../db"
import {
  budgetReminders,
  category,
  categoryLimits,
  userFinancialSummary,
  users,
} from "../db/schema"
import { sendPushNotification } from "../firebaseAdmin"
import { HttpError } from "../utils/http"
import { formatRupees, toPaise } from "../utils/money"
import { logError } from "../utils/error"
import { at, monthStart, now } from "../utils/time"
import { spending } from "./spending"

/** Stands for the overall budget where a category id is expected. */
const OVERALL = 0
const NEARLY = 80
const FULL = 100

type Level = 0 | typeof NEARLY | typeof FULL

interface Change {
  /** Categories the expense counts in. */
  categories: (number | null)[]
  /** When it was spent; only this month's spending can use up a limit. */
  dates: (string | undefined)[]
  /** Why, when it was somebody else: "Bela added Airport hotel. Your share…" */
  cause?: string
}

const levelOf = (spent: number, limit: number): Level => {
  const used = Math.round((spent * 10000) / limit) / 100
  return used >= FULL ? FULL : used >= NEARLY ? NEARLY : 0
}

const rupees = (value: number) => formatRupees(toPaise(value))

/** "Food & Dining" reads as "Food" in a short sentence. */
const shortName = (name: string) => name.split(" & ")[0]

const restOfMonth = () => {
  const today = now()
  const days = today.daysInMonth() - today.date()
  return days === 0
    ? "for today"
    : days === 1
      ? "until tomorrow"
      : `for the next ${days} days`
}

class BudgetService {
  /** The latest income and budget set in or before a month: they carry over. */
  async planFor(userId: string, month: number, year: number) {
    const [plan] = await db
      .select({
        income: userFinancialSummary.totalIncome,
        budget: userFinancialSummary.budget,
      })
      .from(userFinancialSummary)
      .where(
        and(
          eq(userFinancialSummary.userId, userId),
          sql`(${userFinancialSummary.year}, ${userFinancialSummary.month}) <= (${year}::int, ${month}::int)`
        )
      )
      .orderBy(
        desc(userFinancialSummary.year),
        desc(userFinancialSummary.month)
      )
      .limit(1)
    return {
      income: Number(plan?.income ?? 0),
      // Nothing to plan with is the same as no budget.
      budget: Number(plan?.budget) || null,
    }
  }

  /** Each category's monthly limit, by category id. */
  async limitsOf(userId: string, before?: string) {
    const rows = await db
      .select()
      .from(categoryLimits)
      .where(
        and(
          eq(categoryLimits.userId, userId),
          // Only the latest limit is stored. Don't apply it to earlier months.
          before ? sql`${categoryLimits.updatedAt} < ${before}` : undefined
        )
      )
    return new Map(rows.map((row) => [row.categoryId, Number(row.amount)]))
  }

  async remindersOn(userId: string) {
    const [user] = await db
      .select({ on: users.budgetReminders })
      .from(users)
      .where(eq(users.id, userId))
    return user?.on ?? false
  }

  /** Income, budget, the reminder switch, or any of them. */
  async setPlan(
    userId: string,
    plan: {
      income?: number | null
      budget?: number | null
      reminders?: boolean
      month?: number
      year?: number
    }
  ) {
    const { income, budget, reminders } = plan
    if (
      income === undefined &&
      budget === undefined &&
      reminders === undefined
    ) {
      throw new HttpError(400, "Nothing to update")
    }
    if (reminders !== undefined) {
      await db
        .update(users)
        .set({ budgetReminders: reminders })
        .where(eq(users.id, userId))
    }
    if (income === undefined && budget === undefined) return

    const start = monthStart(plan.month, plan.year)
    const [month, year] = [start.month() + 1, start.year()]
    // What isn't being changed carries over into this month's row.
    const carried = await this.planFor(userId, month, year)
    const next = {
      income: income === undefined ? carried.income : (income ?? 0),
      budget: budget === undefined ? carried.budget : budget,
    }
    const values = {
      totalIncome: next.income.toFixed(2),
      budget: next.budget ? next.budget.toFixed(2) : null,
    }
    await db
      .insert(userFinancialSummary)
      .values({ userId, month, year, ...values })
      .onConflictDoUpdate({
        target: [
          userFinancialSummary.userId,
          userFinancialSummary.month,
          userFinancialSummary.year,
        ],
        set: values,
      })
    if (next.budget && budget !== undefined) {
      await this.startFrom(userId, OVERALL, next.budget)
    }
  }

  /** Sets or removes a category's limit. It stays until it is changed. */
  async setLimit(userId: string, categoryId: number, amount: number | null) {
    const [known] = await db
      .select({ id: category.id })
      .from(category)
      .where(eq(category.id, categoryId))
    if (!known) throw new HttpError(404, "Category not found")
    if (!amount) {
      await db
        .delete(categoryLimits)
        .where(
          and(
            eq(categoryLimits.userId, userId),
            eq(categoryLimits.categoryId, categoryId)
          )
        )
      return
    }
    const value = amount.toFixed(2)
    await db
      .insert(categoryLimits)
      .values({ userId, categoryId, amount: value })
      .onConflictDoUpdate({
        target: [categoryLimits.userId, categoryLimits.categoryId],
        set: { amount: value, updatedAt: sql`now()` },
      })
    await this.startFrom(userId, categoryId, amount)
  }

  /**
   * Reminds someone when an expense uses up 80% or all of a limit, once each
   * per limit and month. Never throws: the expense is already saved.
   */
  async check(userId: string, { categories, dates, cause }: Change) {
    try {
      const month = this.thisMonth()
      const counts = dates.some((date) => {
        const spent = date ? at(date) : now()
        return spent.format("YYYY-MM") === month
      })
      if (!counts || !(await this.remindersOn(userId))) return

      const today = now()
      const [limits, plan] = await Promise.all([
        this.limitsOf(userId),
        this.planFor(userId, today.month() + 1, today.year()),
      ])
      const watched = [...new Set(categories)].flatMap((id) =>
        id && limits.has(id) ? [{ id, limit: limits.get(id)! }] : []
      )
      if (plan.budget) watched.push({ id: OVERALL, limit: plan.budget })
      for (const { id, limit } of watched) {
        const spent = await this.spentOn(userId, id)
        const level = levelOf(spent, limit)
        if (level && (await this.reached(userId, id, level))) {
          await this.remind(userId, id, spent, limit, cause)
        }
      }
    } catch (error) {
      logError("Budget reminder failed", error)
    }
  }

  private thisMonth() {
    return now().format("YYYY-MM")
  }

  private async spentOn(userId: string, categoryId: number) {
    const start = monthStart()
    const { rows } = await db.execute(sql`
      SELECT COALESCE(SUM(s.amount), 0)::float8 AS spent
      FROM ${spending(userId)} s
      WHERE s."expenseDate" >= ${start.toISOString()}
        AND s."expenseDate" < ${start.add(1, "month").toISOString()}
        ${categoryId === OVERALL ? sql`` : sql`AND s."categoryId" = ${categoryId}`}
    `)
    return Number(rows[0].spent)
  }

  /** A new limit starts from what is already used, which was just on screen. */
  private async startFrom(userId: string, categoryId: number, limit: number) {
    const level = levelOf(await this.spentOn(userId, categoryId), limit)
    await db
      .insert(budgetReminders)
      .values({ userId, categoryId, month: this.thisMonth(), level })
      .onConflictDoUpdate({
        target: [
          budgetReminders.userId,
          budgetReminders.categoryId,
          budgetReminders.month,
        ],
        set: { level },
      })
  }

  /** True only for the first expense to reach a level this month. */
  private async reached(userId: string, categoryId: number, level: Level) {
    const rows = await db
      .insert(budgetReminders)
      .values({ userId, categoryId, month: this.thisMonth(), level })
      .onConflictDoUpdate({
        target: [
          budgetReminders.userId,
          budgetReminders.categoryId,
          budgetReminders.month,
        ],
        set: { level },
        setWhere: sql`${budgetReminders.level} < ${level}`,
      })
      .returning({ level: budgetReminders.level })
    return rows.length > 0
  }

  private async remind(
    userId: string,
    categoryId: number,
    spent: number,
    limit: number,
    cause?: string
  ) {
    const [known] = categoryId
      ? await db.select().from(category).where(eq(category.id, categoryId))
      : []
    const name = known ? shortName(known.name) : now().format("MMMM")
    const left = Math.round((limit - spent) * 100) / 100
    const title =
      left > 0
        ? `${Math.floor((spent * 100) / limit)}% of your ${name} budget used`
        : left === 0
          ? `Your ${name} budget is used up`
          : known
            ? `${name} is ${rupees(-left)} over budget`
            : `You’re ${rupees(-left)} over your ${name} budget`
    const body =
      left > 0
        ? `${rupees(left)} left ${restOfMonth()}.`
        : (cause ?? `You planned ${rupees(limit)} for ${now().format("MMMM")}.`)
    // Only a push: budgets stay in My money, out of the shared activity list.
    await sendPushNotification(
      userId,
      title,
      body,
      categoryId ? { categoryId: String(categoryId) } : {},
      "budget",
      { inbox: false }
    )
  }
}

export default new BudgetService()
