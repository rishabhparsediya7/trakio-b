import crypto from "crypto"
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm"
import { db } from "../db"
import { otpTransactions, users } from "../db/schema"
import { HttpError } from "../utils/http"
import { sendDeleteAccountEmail } from "../utils/sendMail"
import UsersService from "./usersService"

const CONTEXT = "delete_account"
const EXPIRY_MINUTES = parseInt(process.env.OTP_EXPIRATION_MINUTES || "10")

const normalise = (email: string) => email.trim().toLowerCase()

const findAccount = async (email: string) => {
  const [user] = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(
      and(
        sql`LOWER(${users.email}) = ${normalise(email)}`,
        eq(users.isPlaceholder, false),
        isNull(users.deletedAt)
      )
    )
  return user
}

/**
 * Deleting an account from the web, for people who no longer have the app:
 * an emailed code proves they own the address.
 */
class AccountDeletionService {
  /** Answers the same whether or not the email has an account. */
  async sendCode(email: string) {
    const user = await findAccount(email)
    if (!user) return

    const otp = crypto.randomInt(100000, 1000000).toString()
    const expiresAt = new Date(Date.now() + EXPIRY_MINUTES * 60 * 1000)
    // Only the newest code works.
    await db
      .update(otpTransactions)
      .set({ isUsed: true })
      .where(
        and(
          eq(otpTransactions.email, user.email),
          eq(otpTransactions.context, CONTEXT),
          eq(otpTransactions.isUsed, false)
        )
      )
    await db.insert(otpTransactions).values({
      email: user.email,
      otp,
      context: CONTEXT,
      expiresAt: expiresAt.toISOString(),
    })
    await sendDeleteAccountEmail({ email: user.email, otp })
  }

  async confirm(email: string, otp: string) {
    const user = await findAccount(email)
    const [code] = user
      ? await db
          .select({ id: otpTransactions.id })
          .from(otpTransactions)
          .where(
            and(
              eq(otpTransactions.email, user.email),
              eq(otpTransactions.context, CONTEXT),
              eq(otpTransactions.otp, otp.trim()),
              eq(otpTransactions.isUsed, false),
              gt(otpTransactions.expiresAt, new Date().toISOString())
            )
          )
          .orderBy(desc(otpTransactions.createdAt))
          .limit(1)
      : []
    if (!user || !code)
      throw new HttpError(400, "That code is wrong or has expired")

    await UsersService.deleteAccount(user.id)
  }
}

export default new AccountDeletionService()
