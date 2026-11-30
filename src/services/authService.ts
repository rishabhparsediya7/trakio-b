import bcrypt from "bcrypt"
import crypto from "crypto"
import { sendSignupEmail, sendForgotPasswordEmail } from "../utils/sendMail"
import { db } from "../db/index"
import { users, otpTransactions, refreshTokens } from "../db/schema"
import { eq, desc, and, isNull } from "drizzle-orm"
import { signAccessToken } from "../utils/jwt"

// Short-lived access token (seconds). Default 15 minutes.
const ACCESS_TOKEN_EXPIRY_SECONDS = parseInt(
  process.env.JWT_ACCESS_EXPIRY_SECONDS || "900"
)
// Long-lived refresh token (days). Default 30 days.
const REFRESH_TOKEN_EXPIRY_DAYS = parseInt(
  process.env.JWT_REFRESH_EXPIRY_DAYS || "30"
)

const generateOtp = () => crypto.randomInt(100000, 1000000).toString()

const hashToken = (token: string) =>
  crypto.createHash("sha256").update(token).digest("hex")

/**
 * Issues a short-lived JWT access token plus a rotating opaque refresh token.
 * The refresh token is stored hashed so a DB leak can't be replayed.
 */
async function issueTokens(userId: string) {
  const token = signAccessToken(userId, ACCESS_TOKEN_EXPIRY_SECONDS)
  const refreshToken = crypto.randomBytes(48).toString("hex")
  const expiresAt = new Date(
    Date.now() + REFRESH_TOKEN_EXPIRY_DAYS * 24 * 60 * 60 * 1000
  )
  await db.insert(refreshTokens).values({
    userId,
    tokenHash: hashToken(refreshToken),
    expiresAt: expiresAt.toISOString(),
  })
  return { token, refreshToken }
}

class AuthService {
  async signup(
    email: string,
    firstName: string,
    lastName: string,
    password: string
  ) {
    const saltRounds = 10
    const passwordHash = await bcrypt.hash(password, saltRounds)

    try {
      const isUserExist = await db
        .select()
        .from(users)
        .where(eq(users.email, email))

      const existing = isUserExist[0]
      // A fully-registered account already owns this email.
      if (existing && !existing.isPlaceholder) {
        return {
          success: false,
          message: "User already exists",
        }
      }

      const otp = generateOtp()
      await sendSignupEmail({ email, otp })

      let userId: string | undefined
      if (existing && existing.isPlaceholder) {
        // Claim the placeholder in place so accrued balances/expenses carry over.
        await db
          .update(users)
          .set({
            firstName,
            lastName,
            passwordHash,
            provider: "email",
            isPlaceholder: false,
          })
          .where(eq(users.id, existing.id))
        userId = existing.id
      } else {
        const result = await db
          .insert(users)
          .values({
            email,
            firstName,
            lastName,
            passwordHash,
            provider: "email",
          })
          .returning({ id: users.id })
        userId = result[0]?.id
      }

      const expiresAt = new Date()
      expiresAt.setMinutes(
        expiresAt.getMinutes() +
          parseInt(String(process.env.OTP_EXPIRATION_MINUTES || 10))
      )

      await db.insert(otpTransactions).values({
        email,
        otp,
        context: "signup",
        expiresAt: expiresAt.toISOString(),
      })

      const tokens = await issueTokens(userId as string)

      return {
        success: true,
        message: "User Entry created",
        ...tokens,
        userId,
      }
    } catch (error) {
      console.log("🚀 ~ AuthServices ~ singup ~ error:", error)

      return {
        success: false,
        message: error,
      }
    }
  }

  async findOrCreate(
    email: string,
    firstName: string,
    lastName: string,
    profilePicture: string
  ) {
    try {
      const isUserExist = await db
        .select()
        .from(users)
        .where(eq(users.email, email))

      if (isUserExist.length > 0) {
        const existing = isUserExist[0]
        if (existing.isPlaceholder) {
          // Claim the placeholder in place so accrued balances/expenses carry over.
          await db
            .update(users)
            .set({
              firstName,
              lastName,
              profilePicture,
              provider: "google",
              isEmailVerified: true,
              isPlaceholder: false,
            })
            .where(eq(users.id, existing.id))
        }
        const tokens = await issueTokens(existing.id)

        return {
          success: true,
          message: "Login successful",
          name: firstName + " " + lastName,
          ...tokens,
          userId: existing.id,
          photoUrl: profilePicture,
          email: email,
        }
      }

      const result = await db
        .insert(users)
        .values({
          email,
          firstName,
          lastName,
          passwordHash: "",
          profilePicture,
          provider: "google",
          isEmailVerified: true,
        })
        .returning({ id: users.id })

      const userId = result[0]?.id
      const tokens = await issueTokens(userId)

      return {
        success: true,
        message: "User Entry created",
        ...tokens,
        name: firstName + " " + lastName,
        userId,
        photoUrl: profilePicture,
        email: email,
      }
    } catch (error) {
      console.log("🚀 ~ AuthServices ~ findOrCreate ~ error:", error)

      return {
        success: false,
        message: "Something went wrong. Please try again.",
      }
    }
  }

  async login(email: string, password: string) {
    try {
      const result = await db.select().from(users).where(eq(users.email, email))

      if (result.length === 0) {
        return {
          success: false,
          message: "User not found",
        }
      }

      const user = result[0]

      const isPasswordValid = await bcrypt.compare(password, user.passwordHash)

      if (!isPasswordValid) {
        return {
          success: false,
          message: "Invalid password",
        }
      }

      const tokens = await issueTokens(user.id)

      return {
        success: true,
        message: "Login successful",
        name: user.firstName + " " + user.lastName,
        ...tokens,
        userId: user.id,
      }
    } catch (error) {
      console.log("🚀 ~ AuthServices ~ login ~ error:", error)
      return {
        success: false,
        message: "Login failed",
      }
    }
  }

  async sendOTP(email: string) {
    try {
      const otp = generateOtp()

      const rows = await db.select().from(users).where(eq(users.email, email))

      if (rows.length === 0) {
        return { success: false, message: "User not found" }
      }

      const user = rows[0]

      const expiresAt = new Date()
      expiresAt.setMinutes(
        expiresAt.getMinutes() +
          parseInt(String(process.env.OTP_EXPIRATION_MINUTES || 10))
      )

      // Only the newest code works.
      await db
        .update(otpTransactions)
        .set({ isUsed: true })
        .where(
          and(
            eq(otpTransactions.email, email),
            eq(otpTransactions.context, "forgot_password"),
            eq(otpTransactions.isUsed, false)
          )
        )

      await db.insert(otpTransactions).values({
        email,
        otp,
        context: "forgot_password",
        expiresAt: expiresAt.toISOString(),
      })

      await sendForgotPasswordEmail({ email, otp })
      return {
        success: true,
        email: user.email,
        message: "OTP sent successfully",
        otpExpiration: expiresAt,
      }
    } catch (error) {
      console.log("🚀 ~ AuthServices ~ sendOTP ~ error:", error)
      return { success: false, message: "Failed to send OTP" }
    }
  }

  async verifyOTP(email: string, otp: string) {
    try {
      const otpQuery = await db
        .select()
        .from(otpTransactions)
        .where(
          and(
            eq(otpTransactions.email, email),
            eq(otpTransactions.otp, otp),
            eq(otpTransactions.isUsed, false)
          )
        )
        .orderBy(desc(otpTransactions.createdAt))
        .limit(1)

      if (otpQuery.length === 0) {
        return { success: false, message: "Invalid OTP" }
      }

      const otpRecord = otpQuery[0]
      if (new Date() > new Date(otpRecord.expiresAt)) {
        return { success: false, message: "OTP expired" }
      }

      // A reset code only lets the user continue to the reset step: it is
      // consumed there, and it must never sign anyone in.
      if (otpRecord.context === "forgot_password") {
        return { success: true, message: "OTP verified" }
      }

      await db
        .update(otpTransactions)
        .set({ isUsed: true })
        .where(eq(otpTransactions.id, otpRecord.id))

      const updateResult = await db
        .update(users)
        .set({ isEmailVerified: true })
        .where(eq(users.email, email))
        .returning({ id: users.id })

      if (updateResult.length === 0) {
        return { success: false, message: "User not found" }
      }

      const user = updateResult[0]

      const tokens = await issueTokens(user.id)

      return {
        success: true,
        message: "Email verified successfully",
        ...tokens,
      }
    } catch (error) {
      console.log("🚀 ~ AuthServices ~ verifyOTP ~ error:", error)
      return { success: false, message: "Failed to verify OTP" }
    }
  }

  async updatePassword(
    userId: string,
    currentPassword: string,
    newPassword: string
  ) {
    try {
      const result = await db.select().from(users).where(eq(users.id, userId))

      if (result.length === 0) {
        return { success: false, message: "User not found" }
      }

      const userPasswordHash = result[0].passwordHash
      const isLoginProviderEmail = result[0].provider === "email"

      if (isLoginProviderEmail) {
        if (!currentPassword) {
          return { success: false, message: "Current password is required" }
        }
        const isPasswordValid = await bcrypt.compare(
          currentPassword,
          userPasswordHash
        )
        if (!isPasswordValid) {
          return { success: false, message: "Invalid current password" }
        }
      }

      const saltRounds = 10
      const passwordHash = await bcrypt.hash(newPassword, saltRounds)

      await db.update(users).set({ passwordHash }).where(eq(users.id, userId))

      return { success: true, message: "Password updated successfully" }
    } catch (error) {
      console.log("🚀 ~ AuthServices ~ updatePassword ~ error:", error)
      return { success: false, message: "Failed to update password" }
    }
  }

  // Helper method for reset password flow
  async resetPassword(email: string, otp: string, newPassword: string) {
    try {
      const otpQuery = await db
        .select()
        .from(otpTransactions)
        .where(
          and(
            eq(otpTransactions.email, email),
            eq(otpTransactions.otp, otp),
            eq(otpTransactions.isUsed, false),
            eq(otpTransactions.context, "forgot_password")
          )
        )
        .orderBy(desc(otpTransactions.createdAt))
        .limit(1)

      if (otpQuery.length === 0) {
        return { success: false, message: "Invalid OTP" }
      }

      const otpRecord = otpQuery[0]
      if (new Date() > new Date(otpRecord.expiresAt)) {
        return { success: false, message: "OTP expired" }
      }

      await db
        .update(otpTransactions)
        .set({ isUsed: true })
        .where(eq(otpTransactions.id, otpRecord.id))

      const saltRounds = 10
      const passwordHash = await bcrypt.hash(newPassword, saltRounds)

      const result = await db
        .update(users)
        .set({ passwordHash })
        .where(eq(users.email, email))
        .returning({ id: users.id })

      if (result.length === 0) {
        return { success: false, message: "User not found" }
      }

      // End every existing session: a reset may be recovering a stolen account.
      await db
        .update(refreshTokens)
        .set({ revokedAt: new Date().toISOString() })
        .where(
          and(
            eq(refreshTokens.userId, result[0].id),
            isNull(refreshTokens.revokedAt)
          )
        )

      return { success: true, message: "Password reset successfully" }
    } catch (error) {
      console.log("🚀 ~ AuthServices ~ resetPassword ~ error:", error)
      return { success: false, message: "Failed to reset password" }
    }
  }

  /**
   * Validates a refresh token, rotates it (revokes old, issues new), and
   * returns a fresh access + refresh token pair.
   */
  async refreshAccessToken(refreshToken: string) {
    try {
      if (!refreshToken) {
        return { success: false, message: "Refresh token required" }
      }
      const tokenHash = hashToken(refreshToken)
      const rows = await db
        .select()
        .from(refreshTokens)
        .where(eq(refreshTokens.tokenHash, tokenHash))
        .limit(1)

      if (rows.length === 0) {
        return { success: false, message: "Invalid refresh token" }
      }
      const stored = rows[0]
      if (stored.revokedAt) {
        return { success: false, message: "Refresh token revoked" }
      }
      if (new Date() > new Date(stored.expiresAt)) {
        return { success: false, message: "Refresh token expired" }
      }

      // Rotate: revoke the used token and issue a fresh pair.
      await db
        .update(refreshTokens)
        .set({ revokedAt: new Date().toISOString() })
        .where(eq(refreshTokens.id, stored.id))

      const tokens = await issueTokens(stored.userId)
      return { success: true, ...tokens, userId: stored.userId }
    } catch (error) {
      console.log("🚀 ~ AuthServices ~ refreshAccessToken ~ error:", error)
      return { success: false, message: "Failed to refresh token" }
    }
  }

  /** Revokes a refresh token (logout). Idempotent. */
  async revokeRefreshToken(refreshToken: string) {
    try {
      if (refreshToken) {
        await db
          .update(refreshTokens)
          .set({ revokedAt: new Date().toISOString() })
          .where(eq(refreshTokens.tokenHash, hashToken(refreshToken)))
      }
      return { success: true, message: "Logged out" }
    } catch (error) {
      console.log("🚀 ~ AuthServices ~ revokeRefreshToken ~ error:", error)
      return { success: false, message: "Failed to logout" }
    }
  }
}

export default new AuthService()
