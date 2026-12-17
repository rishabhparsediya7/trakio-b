import { body } from "express-validator"
import AccountDeletionService from "../services/accountDeletionService"
import { handle, validate } from "../utils/http"

export const sendDeletionCode = [
  ...validate([body("email").isEmail().withMessage("Enter a valid email")]),
  handle(async (req) => {
    await AccountDeletionService.sendCode(String(req.body.email))
    return { message: "If an account uses this email, we've sent it a code." }
  }),
]

export const confirmDeletion = [
  ...validate([
    body("email").isEmail().withMessage("Enter a valid email"),
    body("otp")
      .isString()
      .trim()
      .isLength({ min: 6, max: 6 })
      .withMessage("Enter the 6-digit code"),
  ]),
  handle(async (req) => {
    await AccountDeletionService.confirm(
      String(req.body.email),
      String(req.body.otp)
    )
    return { message: "Your account has been deleted." }
  }),
]
