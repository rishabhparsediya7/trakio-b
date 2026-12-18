import express from "express"
import {
  addExpenses,
  deleteExpense,
  getExpenses,
  getOptions,
  getReport,
  getSummary,
  guessCategory,
  parseText,
  setLimit,
  setPlan,
  updateExpense,
} from "../controllers/expenseController"
import authenticateJWT from "../middlewares/authenticate"

const expenseRouter = express.Router()

expenseRouter.use(authenticateJWT)

expenseRouter.get("/", getExpenses)
expenseRouter.post("/add", addExpenses)
expenseRouter.post("/parse-text", parseText)
expenseRouter.post("/guess-category", guessCategory)
expenseRouter.get("/options", getOptions)
expenseRouter.get("/summary", getSummary)
expenseRouter.put("/plan", setPlan)
expenseRouter.put("/limits/:categoryId", setLimit)
expenseRouter.get("/generate-report", getReport)
expenseRouter.put("/:id", updateExpense)
expenseRouter.delete("/:id", deleteExpense)

export default expenseRouter
