import assert from "node:assert/strict"
import test from "node:test"
import { OAuth2Client } from "google-auth-library"
import { testAuthApi } from "../helpers/testAuthApi"

test("Google sign-in requires a verified address and preserves returning account identity", async (t) => {
  const { api, db } = await testAuthApi(t)
  const path = "/api/auth/signin-with-google"
  const email = "google-signin@example.invalid"
  const verifier = t.mock.method(
    OAuth2Client.prototype,
    "verifyIdToken",
    async ({ idToken }: { idToken: string }) => ({
      getPayload: () =>
        idToken === "no-payload"
          ? undefined
          : {
              email,
              email_verified: idToken === "verified",
              given_name: "Rahul",
              family_name: "Test",
              picture: "https://example.invalid/avatar",
            },
    })
  )
  type Reply = {
    success: boolean
    userId: string
    email: string
    message: string
  }
  const signin = (token: string) =>
    api.request<Reply>("POST", path, { headers: { "id-token": token } })
  assert.equal((await api.request("POST", path)).status, 400)
  assert.equal((await signin("no-payload")).status, 401)
  const unverified = await signin("unverified")
  assert.equal(unverified.status, 401)
  assert.equal(unverified.body.message, "Google email is not verified")
  const first = await signin("verified")
  assert.equal(first.status, 200)
  assert.equal(first.body.email, email)
  assert.ok(first.body.userId)
  assert.equal((await signin("verified")).body.userId, first.body.userId)
  assert.equal(verifier.mock.callCount(), 4)

  const failed = t.mock.method(db.$client, "query", () => {
    throw new Error("Database unavailable")
  })
  try {
    const unavailable = await signin("verified")
    assert.equal(unavailable.status, 400)
    assert.equal(
      unavailable.body.message,
      "Something went wrong. Please try again."
    )
  } finally {
    failed.mock.restore()
  }
})
