import express from "express"
import {
  confirmDeletion,
  sendDeletionCode,
} from "../controllers/accountController"
import { limitByEmail } from "../middlewares/rateLimit"

// Used by the /delete-account web page. No login: the emailed code is the proof.
const accountRouter = express.Router()

const FIFTEEN_MINUTES = 15 * 60 * 1000

accountRouter.post(
  "/delete/send-code",
  limitByEmail(5, FIFTEEN_MINUTES),
  sendDeletionCode
)
accountRouter.post(
  "/delete/confirm",
  limitByEmail(8, FIFTEEN_MINUTES),
  confirmDeletion
)

export default accountRouter
