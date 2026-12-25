import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import test from "node:test"
import express from "express"
import { readMailOtp, waitForMail } from "../helpers/mailpit"
import { testDatabase } from "../helpers/testDatabase"
import { testHttpServer } from "../helpers/testHttpServer"

test("signup delivers a usable verification code to Mailpit", async (t) => {
  const { cleanup } = await testDatabase(t)
  const { default: authRouter } = await import("../../src/routes/authRouter")
  const app = express()
  app.use(express.json())
  app.use("/api/auth", authRouter)
  const api = await testHttpServer(createServer(app), cleanup)
  const email = `signup-${randomUUID()}@example.invalid`

  const { signupToken } = await api.post<{ signupToken: string }>(
    "/api/auth/signup",
    {
      email,
      firstName: "Neha",
      lastName: "Test",
      password: randomUUID(),
    }
  )
  assert.ok(signupToken, "Signup should return a verification token")

  const message = await waitForMail(email)
  assert.deepEqual(
    message.To.map(({ Address }) => Address),
    [email]
  )
  assert.equal(message.From.Address, "mail@trakio.test")
  assert.equal(message.Subject, "Verify your email address")
  const verified = await api.post<{ userId: string; token: string }>(
    "/api/auth/verify-otp",
    { email, otp: readMailOtp(message), signupToken }
  )
  assert.ok(verified.userId, "Verification should create the account")
  assert.ok(verified.token, "Verification should issue an access token")
})
