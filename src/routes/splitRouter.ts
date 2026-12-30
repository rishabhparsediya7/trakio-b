import express from "express"
import {
  createSplit,
  deleteSplit,
  getSplit,
  splitHistory,
  listEntries,
  remind,
  settle,
  undoSettle,
  updateSplit,
} from "../controllers/splitController"
import authenticateJWT from "../middlewares/authenticate"
import multer from "multer"
import { uploadSplitReceipt } from "../controllers/splitReceiptController"

const splitRouter = express.Router()

splitRouter.use(authenticateJWT)

splitRouter.post("/create", createSplit)
splitRouter.post(
  "/:id/receipt",
  multer({ dest: "uploads/", limits: { fileSize: 10 * 1024 * 1024 } }).single(
    "file"
  ),
  uploadSplitReceipt
)
splitRouter.get("/details/:id", getSplit)
splitRouter.get("/:id/history", splitHistory)
splitRouter.put("/:id", updateSplit)
splitRouter.delete("/:id", deleteSplit)

// Expenses and payments together: ?groupId, ?friendId, ?search, ?page
splitRouter.get("/entries", listEntries)

splitRouter.post("/settle", settle)
splitRouter.delete("/settle/:batchId", undoSettle)
splitRouter.post("/remind", remind)

export default splitRouter
