import assert from "node:assert/strict"
import test from "node:test"
import { and, eq } from "drizzle-orm"
import { accountDeletionFixture } from "../helpers/accountDeletionFixture"
import { readMailOtp, waitForMail } from "../helpers/mailpit"

test("web account deletion requires a current emailed code and preserves the shared ledger", async (t) => {
  const fixture = await accountDeletionFixture(t)
  const { db, schema, api, expectRejectedPost } = fixture
  const { email } = fixture.owner
  const sendCode = "/api/account/delete/send-code"
  const confirm = "/api/account/delete/confirm"
  const rejection = "That code is wrong or has expired"

  const requested = await api.post(sendCode, { email })
  assert.deepEqual(
    await api.post(sendCode, { email: "unknown-account@example.invalid" }),
    requested
  )
  const firstMail = await waitForMail(email)
  assert.equal(firstMail.Subject, "Your code to delete your Trakio account")
  const otp = readMailOtp(firstMail)
  const wrongOtp = (otp.startsWith("1") ? "2" : "1") + otp.slice(1)
  await expectRejectedPost(confirm, { email, otp: wrongOtp }, 400, rejection)
  await fixture.assertActive()

  await db
    .update(schema.otpTransactions)
    .set({ expiresAt: "2000-01-01T00:00:00.000Z" })
    .where(
      and(
        eq(schema.otpTransactions.email, email),
        eq(schema.otpTransactions.context, "delete_account")
      )
    )
  await expectRejectedPost(confirm, { email, otp }, 400, rejection)
  await fixture.assertActive()

  await api.post(sendCode, { email })
  const currentMail = await waitForMail(email, firstMail.ID)
  const deletion = { email, otp: readMailOtp(currentMail) }
  await api.post(confirm, deletion)
  await expectRejectedPost(confirm, deletion, 400, rejection)
  await fixture.assertDeleted()
})
