import express from "express"
import {
  login,
  sendOTP,
  resendOTP,
  signinWithGoogle,
  signup,
  verifyOTP,
  updatePassword,
  resetPassword,
  refreshToken,
  logout,
} from "../controllers/authController"
import authenticateJWT from "../middlewares/authenticate"
import { limitByEmail } from "../middlewares/rateLimit"

const authRouter = express.Router()

const FIFTEEN_MINUTES = 15 * 60 * 1000
// One shared limit for both endpoints that accept a code, so guesses can't be
// split between them. A normal reset uses two (verify, then reset).
const otpGuessLimit = limitByEmail(8, FIFTEEN_MINUTES)
const otpSendLimit = limitByEmail(5, FIFTEEN_MINUTES)

authRouter.post("/signup", otpSendLimit, signup)

authRouter.post("/login", login)

authRouter.post("/verify-otp", otpGuessLimit, verifyOTP)

authRouter.post("/resend-otp", otpSendLimit, resendOTP)

authRouter.post("/send-otp", otpSendLimit, sendOTP)

authRouter.post("/signin-with-google", signinWithGoogle)

authRouter.post("/reset-password", otpGuessLimit, resetPassword)

// Refresh & logout must work with an expired/absent access token, so they
// live before the authenticate middleware (they carry their own refresh token).
authRouter.post("/refresh", refreshToken)
authRouter.post("/logout", logout)

authRouter.use(authenticateJWT)
authRouter.put("/update-password", updatePassword)

export default authRouter
