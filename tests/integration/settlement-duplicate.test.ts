import assert from "node:assert/strict"
import test from "node:test"
import type { NextFunction } from "express"
import { settlementFixture } from "../helpers/settlementFixture"

test("simultaneous full settlement requests record exactly one payment", async (t) => {
  // Hold the first HTTP request until the second reaches the server.
  let firstRequest: NextFunction | undefined
  const fixture = await settlementFixture(t, "group", (_req, _res, next) => {
    if (!firstRequest) {
      firstRequest = next
      return
    }
    const releaseFirst = firstRequest
    firstRequest = undefined
    releaseFirst()
    next()
  })
  assert.deepEqual(await fixture.balances(), { debtor: -7505, creditor: 7505 })
  assert.deepEqual(await fixture.payments(), [])

  const results = await Promise.all([
    fixture.settle(75.05),
    fixture.settle(75.05),
  ])
  const accepted = results.find(({ status }) => status === 201)
  const rejected = results.find(({ status }) => status === 400)
  assert.ok(accepted?.body.success, "One request should record the payment")
  assert.deepEqual(rejected?.body, {
    success: false,
    message: "Nothing to settle",
  })

  const payments = await fixture.payments()
  assert.equal(payments.length, 1)
  const [payment] = payments
  assert.equal(payment.groupId, fixture.groupId)
  assert.equal(payment.payerId, fixture.debtorId)
  assert.equal(payment.payeeId, fixture.creditorId)
  assert.equal(payment.amount, "75.05")
  assert.equal(payment.batchId, accepted.body.data.batchId)
  assert.deepEqual(
    accepted.body.data.payments.map(({ id }) => id),
    [payment.id]
  )
  assert.deepEqual(await fixture.balances(), { debtor: 0, creditor: 0 })
})
