import { body, param, query } from "express-validator"
import SplitService from "../services/splitService"
import { readGroup, canViewSplitExpense } from "../services/groupHistory"
import { getHistory } from "../services/expenseHistoryService"
import { handle, HttpError, paging, validate } from "../utils/http"
import { SPLIT_TYPES } from "../utils/money"

const splitFields = [
  body("description")
    .isString()
    .trim()
    .isLength({ min: 1, max: 200 })
    .withMessage("Description is required"),
  body("totalAmount")
    .isFloat({ min: 0.01, max: 99999999 })
    .withMessage("Amount must be a positive number"),
  body("splitType")
    .default("equal")
    .isIn([...SPLIT_TYPES])
    .withMessage("Unknown split method"),
  body("participants")
    .isArray({ min: 1, max: 100 })
    .withMessage("At least one participant is required"),
  body("participants.*.userId")
    .isUUID()
    .withMessage("Invalid participant userId"),
  body("participants.*.value")
    .optional()
    .isFloat({ min: -99999999, max: 99999999 })
    .withMessage("Invalid split value"),
  body("paidBy").isUUID().withMessage("paidBy must be a valid userId"),
  body("category")
    .optional({ values: "falsy" })
    .isInt({ min: 1 })
    .toInt()
    .withMessage("Invalid category"),
  body("categoryPicked").optional().isBoolean({ strict: true }),
  body("expenseDate")
    .optional({ values: "falsy" })
    .isISO8601()
    .withMessage("Invalid date"),
]

export const createSplit = [
  ...validate([
    ...splitFields,
    body("groupId")
      .optional({ values: "falsy" })
      .isUUID()
      .withMessage("Invalid group"),
  ]),
  handle(
    (req) =>
      SplitService.create(req.userId, req.body.groupId || null, req.body),
    201
  ),
]

export const updateSplit = [
  ...validate([
    param("id").isUUID().withMessage("Invalid split"),
    body("version").optional().isInt({ min: 1 }).toInt(),
    ...splitFields,
  ]),
  handle((req) => SplitService.update(req.params.id, req.userId, req.body)),
]

const requireVisible = async (id: string, userId: string) => {
  if (!(await canViewSplitExpense(id, userId))) {
    throw new HttpError(404, "Split not found")
  }
}

export const getSplit = handle(async (req) => {
  return SplitService.details(req.params.id, req.userId)
})

export const splitHistory = [
  ...validate([param("id").isUUID().withMessage("Invalid split")]),
  handle((req) => getHistory(req.params.id, req.userId)),
]

export const deleteSplit = handle(async (req) => {
  await requireVisible(req.params.id, req.userId)
  await SplitService.remove(
    req.params.id,
    req.userId,
    Number(req.query.version)
  )
})

export const listEntries = [
  ...validate([
    query("groupId").optional().isUUID().withMessage("Invalid group"),
    query("friendId").optional().isUUID().withMessage("Invalid friend"),
    query("search").optional().isString().isLength({ max: 100 }),
  ]),
  handle(async (req) => {
    const { groupId, friendId, search } = req.query as Record<string, string>
    if (groupId) await readGroup(groupId, req.userId)
    const { limit, offset } = paging(req, 30)
    // One extra row tells the app whether there is another page.
    const entries = await SplitService.listEntries({
      userId: req.userId,
      groupId,
      friendId,
      search,
      limit: limit + 1,
      offset,
    })
    return { entries: entries.slice(0, limit), hasMore: entries.length > limit }
  }),
]

export const settle = [
  ...validate([
    body("friendId").isUUID().withMessage("Invalid friend"),
    body("groupId")
      .optional({ values: "null" })
      .isUUID()
      .withMessage("Invalid group"),
    body("amount")
      .optional()
      .isFloat({ min: 0.01 })
      .withMessage("Amount must be positive"),
    body("note").optional().isString().trim().isLength({ max: 200 }),
  ]),
  handle((req) => SplitService.settle(req.userId, req.body), 201),
]

export const undoSettle = [
  ...validate([param("batchId").isUUID().withMessage("Invalid payment")]),
  handle((req) => SplitService.undoSettle(req.params.batchId, req.userId)),
]

export const remind = [
  ...validate([body("friendId").isUUID().withMessage("Invalid friend")]),
  handle((req) => SplitService.remind(req.userId, req.body.friendId)),
]
