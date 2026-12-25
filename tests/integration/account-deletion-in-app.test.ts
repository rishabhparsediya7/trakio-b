import assert from "node:assert/strict"
import test from "node:test"
import { accountDeletionFixture } from "../helpers/accountDeletionFixture"

test("in-app account deletion requires login and preserves the shared ledger", async (t) => {
  const fixture = await accountDeletionFixture(t)
  const path = "/api/users/me"
  const denied = await fixture.api.request("DELETE", path)
  assert.equal(denied.status, 401)
  await fixture.assertActive()

  const deleted = await fixture.api.request("DELETE", path, {
    token: fixture.ownerSession.token,
  })
  assert.equal(deleted.status, 200)
  assert.deepEqual(deleted.body, { success: true, data: null })
  await fixture.assertDeleted()
})
