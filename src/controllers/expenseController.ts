import { Request } from "express"
import { body, param, query, ValidationChain } from "express-validator"
import BudgetService from "../services/budgetService"
import CategoryService from "../services/categoryService"
import ExpenseService from "../services/expenseService"
import { createExpenseReport } from "../services/reportService"
import { parseRawTextToDrafts } from "../utils/expenseParser"
import { handle, HttpError, paging, validate } from "../utils/http"

const expenseFields = (prefix = "", edit = false) => {
  const field = (name: string) => {
    const chain = body(prefix + name)
    return edit ? chain.optional() : chain
  }
  const id = (name: string): ValidationChain =>
    body(prefix + name)
      .optional({ values: "falsy" })
      .isInt({ min: 1 })
      .withMessage(`Invalid ${name}`)
  return [
    field("amount")
      .isFloat({ min: 0.01, max: 99999999 })
      .withMessage("Amount must be a positive number"),
    field("description")
      .isString()
      .trim()
      .isLength({ min: 1, max: 200 })
      .withMessage("Description is required"),
    id("category"),
    body(prefix + "categoryPicked")
      .optional()
      .isBoolean({ strict: true }),
    id("paymentMethod"),
    body(prefix + "expenseDate")
      .optional({ values: "falsy" })
      .isISO8601()
      .withMessage("Invalid date"),
  ]
}

const expenseId = param("id").isUUID().withMessage("Invalid expense")

const month = (where: typeof body) => [
  where("month").optional().isInt({ min: 1, max: 12 }).toInt(),
  where("year").optional().isInt({ min: 2000, max: 2200 }).toInt(),
]

const filters = (req: Request) => {
  const text = (name: string) => {
    const value = req.query[name]
    return typeof value === "string" ? value : undefined
  }
  return {
    filter: text("filter"),
    month: Number(req.query.month) || undefined,
    year: Number(req.query.year) || undefined,
    startDate: text("startDate"),
    endDate: text("endDate"),
    categoryId: text("categoryId"),
    paymentMethodId: text("paymentMethodId"),
    source: text("source"),
    sortBy: text("sortBy"),
    sortOrder: text("sortOrder"),
  }
}

/** One or many: the quick-add screen saves several at once. */
export const addExpenses = [
  ...validate([
    body("expenses")
      .isArray({ min: 1, max: 100 })
      .withMessage("Add at least one expense"),
    ...expenseFields("expenses.*."),
  ]),
  handle((req) => ExpenseService.add(req.userId, req.body.expenses), 201),
]

export const updateExpense = [
  ...validate([expenseId, ...expenseFields("", true)]),
  handle((req) => {
    const { amount, description, category, categoryPicked } = req.body
    const { expenseDate, paymentMethod } = req.body
    return ExpenseService.update(req.params.id, req.userId, {
      amount,
      description,
      category,
      categoryPicked,
      expenseDate,
      paymentMethod,
    })
  }),
]

export const deleteExpense = [
  ...validate([expenseId]),
  handle((req) => ExpenseService.remove(req.params.id, req.userId)),
]

export const getExpenses = [
  ...validate(month(query as typeof body)),
  handle((req) => {
    const { limit, offset } = paging(req, 10)
    return ExpenseService.list(req.userId, { ...filters(req), limit, offset })
  }),
]

export const getSummary = [
  ...validate(month(query as typeof body)),
  handle((req) =>
    ExpenseService.summary(
      req.userId,
      Number(req.query.month) || undefined,
      Number(req.query.year) || undefined
    )
  ),
]

export const setPlan = [
  ...validate([
    body(["income", "budget"])
      .optional({ values: "null" })
      .isFloat({ min: 0, max: 9999999999 })
      .withMessage("Enter a valid amount")
      .toFloat(),
    body("reminders").optional().isBoolean({ strict: true }),
    ...month(body),
  ]),
  handle((req) => {
    const { income, budget, reminders, month, year } = req.body
    return BudgetService.setPlan(req.userId, {
      income,
      budget,
      reminders,
      month,
      year,
    })
  }),
]

/** A category's monthly limit. No amount, or null, removes it. */
export const setLimit = [
  ...validate([
    param("categoryId").isInt({ min: 1 }).toInt(),
    body("amount")
      .optional({ values: "null" })
      .isFloat({ min: 1, max: 9999999999 })
      .withMessage("Enter a valid amount")
      .toFloat(),
  ]),
  handle((req) =>
    BudgetService.setLimit(
      req.userId,
      Number(req.params.categoryId),
      req.body.amount ?? null
    )
  ),
]

export const getOptions = handle(() => ExpenseService.options())

/** Quick add: turns typed text into drafts for the person to check. */
export const parseText = handle(async (req) => {
  const { rawText } = req.body
  if (typeof rawText !== "string" || !rawText.trim()) {
    throw new HttpError(400, "Raw text is required")
  }
  return Promise.all(
    parseRawTextToDrafts(rawText)
      .slice(0, 100)
      .map(async (draft) => ({
        ...draft,
        category: await CategoryService.resolve(req.userId, draft.description),
      }))
  )
})

/** The category a note is probably about, or null when it isn't clear. */
export const guessCategory = [
  ...validate([
    body("note")
      .isString()
      .trim()
      .isLength({ min: 1, max: 200 })
      .withMessage("What was it for?"),
  ]),
  handle(async (req) => ({
    categoryId: await CategoryService.guess(req.userId, req.body.note),
  })),
]

export const getReport = [
  ...validate(month(query as typeof body)),
  handle(async (req, res) => {
    const pdf = await createExpenseReport(req.userId, filters(req))
    res.setHeader("Content-Type", "application/pdf")
    res.setHeader("Content-Disposition", "attachment; filename=report.pdf")
    res.end(pdf)
  }),
]
