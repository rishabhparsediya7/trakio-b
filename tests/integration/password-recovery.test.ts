import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test from "node:test"
import { and, eq } from "drizzle-orm"
import { readMailOtp, waitForMail } from "../helpers/mailpit"
import { testAuthApi } from "../helpers/testAuthApi"

test("password recovery uses a single-use emailed code and revokes existing refresh tokens", async (t) => {
  const { db, schema, api, createVerifiedUser, login, expectRejectedPost } =
    await testAuthApi(t)
  const { id, email, password } = await createVerifiedUser()
  const sessions = await Promise.all([
    login(email, password),
    login(email, password),
  ])
  assert.ok(sessions[0].refreshToken)
  assert.ok(sessions[1].refreshToken)
  assert.notEqual(sessions[0].refreshToken, sessions[1].refreshToken)

  const newPassword = randomUUID()
  await api.post("/api/auth/send-otp", { email })
  const firstMail = await waitForMail(email)
  await db
    .update(schema.otpTransactions)
    .set({ expiresAt: "2000-01-01T00:00:00.000Z" })
    .where(
      and(
        eq(schema.otpTransactions.email, email),
        eq(schema.otpTransactions.context, "forgot_password")
      )
    )
  await expectRejectedPost(
    "/api/auth/reset-password",
    { email, otp: readMailOtp(firstMail), newPassword },
    400,
    "OTP expired"
  )

  await api.post("/api/auth/send-otp", { email })
  const resetMail = await waitForMail(email, firstMail.ID)
  assert.equal(resetMail.Subject, "Password Reset Request")
  const otp = readMailOtp(resetMail)
  const reset = { email, otp, newPassword }
  const wrongOtp = (otp.startsWith("1") ? "2" : "1") + otp.slice(1)
  await expectRejectedPost(
    "/api/auth/reset-password",
    { ...reset, otp: wrongOtp },
    400,
    "Invalid OTP"
  )

  const verified = await api.post("/api/auth/verify-otp", { email, otp })
  assert.deepEqual(verified, { success: true, message: "OTP verified" })
  await api.post("/api/auth/reset-password", reset)
  await expectRejectedPost(
    "/api/auth/reset-password",
    reset,
    400,
    "Invalid OTP"
  )

  for (const { refreshToken } of sessions) {
    await expectRejectedPost(
      "/api/auth/refresh",
      { refreshToken },
      401,
      "Refresh token revoked"
    )
  }
  await expectRejectedPost(
    "/api/auth/login",
    { email, password },
    400,
    "Invalid password"
  )
  const recovered = await login(email, newPassword)
  assert.equal(recovered.userId, id)
  assert.ok(recovered.refreshToken)
})
