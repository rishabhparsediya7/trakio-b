import assert from "node:assert/strict"
import test from "node:test"
import { eq } from "drizzle-orm"
import { testAuthApi } from "../helpers/testAuthApi"

test("login, access token expiry, refresh rotation and logout", async (t) => {
  const {
    db,
    schema,
    api,
    createVerifiedUser,
    login,
    refresh,
    expectRejectedPost,
  } = await testAuthApi(t)
  const { signAccessToken } = await import("../../src/utils/jwt")
  const user = await createVerifiedUser()
  await expectRejectedPost(
    "/api/auth/login",
    { email: user.email, password: user.password + "-wrong" },
    400,
    "Invalid password"
  )

  const session = await login(user.email, user.password)
  assert.equal(session.userId, user.id)
  assert.ok(session.token)
  assert.ok(session.refreshToken)

  const expiredAccess = signAccessToken(user.id, -1)
  const expired = await api.request<{ code: string }>("GET", "/api/users/me", {
    token: expiredAccess,
  })
  assert.equal(expired.status, 401)
  assert.equal(expired.body.code, "TOKEN_EXPIRED")

  const rotated = await refresh(session.refreshToken, expiredAccess)
  assert.equal(rotated.userId, user.id)
  assert.ok(rotated.refreshToken)
  assert.notEqual(rotated.refreshToken, session.refreshToken)
  const profile = await api.request<{ data: { id: string } }>(
    "GET",
    "/api/users/me",
    { token: rotated.token }
  )
  assert.equal(profile.status, 200)
  assert.equal(profile.body.data.id, user.id)

  await expectRejectedPost(
    "/api/auth/refresh",
    { refreshToken: session.refreshToken },
    401,
    "Refresh token revoked"
  )
  const revoke = { refreshToken: rotated.refreshToken }
  await api.post("/api/auth/logout", revoke)
  await api.post("/api/auth/logout", revoke)
  await expectRejectedPost(
    "/api/auth/refresh",
    revoke,
    401,
    "Refresh token revoked"
  )

  const expiredSession = await login(user.email, user.password)
  await db
    .update(schema.refreshTokens)
    .set({ expiresAt: "2000-01-01T00:00:00.000Z" })
    .where(eq(schema.refreshTokens.userId, user.id))
  await expectRejectedPost(
    "/api/auth/refresh",
    { refreshToken: expiredSession.refreshToken },
    401,
    "Refresh token expired"
  )
})
