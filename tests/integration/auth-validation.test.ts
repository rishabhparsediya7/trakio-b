import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test from "node:test"
import { eq } from "drizzle-orm"
import { readMailOtp, waitForMail } from "../helpers/mailpit"
import { testAuthApi } from "../helpers/testAuthApi"

test("signup retries, current-password changes, and authentication errors preserve account state", async (t) => {
  const { api, db, schema, createVerifiedUser, login, expectRejectedPost } =
    await testAuthApi(t)
  const account = await createVerifiedUser()
  const session = await login(account.email, account.password)
  const auth = "/api/auth"
  for (const path of [
    "/login",
    "/signup",
    "/verify-otp",
    "/send-otp",
    "/reset-password",
    "/refresh",
    "/resend-otp",
  ]) {
    assert.equal(
      (await api.request("POST", auth + path, { body: {} })).status,
      400
    )
  }
  await expectRejectedPost(
    auth + "/signup",
    {
      email: account.email,
      password: account.password,
      firstName: "Neha",
      lastName: "Test",
    },
    400,
    "User already exists"
  )
  await expectRejectedPost(
    auth + "/send-otp",
    { email: "missing@example.invalid" },
    400,
    "User not found"
  )

  const newPassword = randomUUID()
  const update = "/api/auth/update-password"
  for (const [body, message] of [
    [{}, "Password is required"],
    [{ password: newPassword }, "Confirm password is required"],
    [
      { password: newPassword, confirmPassword: "different" },
      "Passwords do not match",
    ],
    [
      { password: newPassword, confirmPassword: newPassword },
      "Current password is required",
    ],
    [
      {
        currentPassword: "wrong",
        password: newPassword,
        confirmPassword: newPassword,
      },
      "Invalid current password",
    ],
  ] as const) {
    const response = await api.request("PUT", update, {
      body,
      token: session.token,
    })
    assert.deepEqual(response, {
      status: 400,
      body: { success: false, message },
    })
  }
  const changed = await api.request("PUT", update, {
    token: session.token,
    body: {
      currentPassword: account.password,
      password: newPassword,
      confirmPassword: newPassword,
    },
  })
  assert.equal(changed.status, 200)
  assert.equal((await login(account.email, newPassword)).userId, account.id)

  await db
    .update(schema.users)
    .set({ isEmailVerified: false })
    .where(eq(schema.users.id, account.id))
  await expectRejectedPost(
    auth + "/refresh",
    { refreshToken: session.refreshToken },
    401,
    "Email not verified"
  )
  const unverified = await api.request<{ signupToken: string; code: string }>(
    "POST",
    auth + "/login",
    {
      body: { email: account.email, password: newPassword },
    }
  )
  assert.equal(unverified.status, 400)
  assert.equal(unverified.body.code, "EMAIL_NOT_VERIFIED")
  const firstMail = await waitForMail(account.email)
  const otp = readMailOtp(firstMail)
  await expectRejectedPost(
    auth + "/verify-otp",
    { email: account.email, otp },
    400,
    "Please sign up again"
  )
  await expectRejectedPost(
    auth + "/resend-otp",
    { email: account.email, signupToken: "unknown" },
    400,
    "Please sign up again"
  )
  await db
    .update(schema.otpTransactions)
    .set({
      createdAt: "2000-01-01T00:00:00Z",
      expiresAt: "2000-01-01T00:00:00Z",
    })
    .where(eq(schema.otpTransactions.email, account.email))
  await expectRejectedPost(
    auth + "/verify-otp",
    {
      email: account.email,
      otp,
      signupToken: unverified.body.signupToken,
    },
    400,
    "OTP expired"
  )
  await api.post(auth + "/resend-otp", {
    email: account.email,
    signupToken: unverified.body.signupToken,
  })
  const resent = await waitForMail(account.email, firstMail.ID)
  assert.equal(
    (
      await api.post<{ userId: string }>(auth + "/verify-otp", {
        email: account.email,
        otp: readMailOtp(resent),
        signupToken: unverified.body.signupToken,
      })
    ).userId,
    account.id
  )

  for (let attempt = 0; attempt < 2; attempt++) {
    await expectRejectedPost(
      auth + "/resend-otp",
      { email: account.email, signupToken: "unknown" },
      400,
      "Please sign up again"
    )
  }
  await expectRejectedPost(
    auth + "/resend-otp",
    { email: account.email, signupToken: unverified.body.signupToken },
    429,
    "Too many attempts. Please try again later."
  )
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 16 * 60_000 })
  const { signAccessToken } = await import("../../src/utils/jwt")
  const activeToken = signAccessToken(account.id, 120)
  const failed = t.mock.method(db.$client, "query", () => {
    throw new Error("Database unavailable")
  })
  try {
    for (const [path, body, status, message] of [
      [
        "/signup",
        {
          email: account.email,
          password: newPassword,
          firstName: "Neha",
          lastName: "Test",
        },
        400,
        "Something went wrong. Please try again.",
      ],
      [
        "/login",
        { email: account.email, password: newPassword },
        400,
        "Login failed",
      ],
      ["/send-otp", { email: account.email }, 400, "Failed to send OTP"],
      [
        "/verify-otp",
        { email: account.email, otp, signupToken: unverified.body.signupToken },
        400,
        "Failed to verify OTP",
      ],
      [
        "/resend-otp",
        { email: account.email, signupToken: unverified.body.signupToken },
        400,
        "Failed to send code",
      ],
      [
        "/reset-password",
        { email: account.email, otp, newPassword },
        400,
        "Failed to reset password",
      ],
      [
        "/refresh",
        { refreshToken: session.refreshToken },
        401,
        "Failed to refresh token",
      ],
    ] as const)
      await expectRejectedPost(auth + path, body, status, message)
    const logout = await api.request("POST", auth + "/logout", {
      body: { refreshToken: session.refreshToken },
    })
    assert.deepEqual(logout.body, {
      success: false,
      message: "Failed to logout",
    })
    const failedUpdate = await api.request("PUT", update, {
      token: activeToken,
      body: {
        currentPassword: newPassword,
        password: account.password,
        confirmPassword: account.password,
      },
    })
    assert.deepEqual(failedUpdate, {
      status: 400,
      body: { success: false, message: "Failed to update password" },
    })
  } finally {
    failed.mock.restore()
  }
})
