import assert from "node:assert/strict"
import test from "node:test"
import { settlementFixture } from "../helpers/settlementFixture"

test("an overpayment is rejected without recording a payment or changing either balance", async (t) => {
  const fixture = await settlementFixture(t, "direct")
  const before = await fixture.balances()
  assert.deepEqual(before, { debtor: -7505, creditor: 7505 })
  assert.deepEqual(await fixture.payments(), [])

  const response = await fixture.settle(75.06)
  assert.equal(response.status, 400)
  assert.deepEqual(response.body, {
    success: false,
    message: "That's more than what is owed",
  })

  assert.deepEqual(await fixture.payments(), [])
  assert.deepEqual(await fixture.balances(), before)
})
