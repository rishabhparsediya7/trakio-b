import assert from "node:assert/strict"
import test from "node:test"
import { errorMessage } from "../../src/utils/error"

test("errorMessage unwraps causes and removes query detail", () => {
  const cause = new Error("Cannot use a pool after calling end on the pool")
  const error = Object.assign(
    new Error('Failed query: select * from "users"\nparams: [secret-value]'),
    { cause }
  )

  assert.equal(errorMessage(error), "Cannot use a pool after calling end on the pool")
})

test("errorMessage handles unknown values and multiline errors", () => {
  assert.equal(errorMessage(new Error("first line\nsecond line")), "first line")
  assert.equal(errorMessage("plain failure"), "Unknown error")
})

test("errorMessage hides queries without a cause and handles circular causes", () => {
  assert.equal(
    errorMessage(new Error('Failed query: select * from users\nparams: secret')),
    "Database query failed"
  )
  const cyclic = new Error("connection lost")
  Object.assign(cyclic, { cause: cyclic })
  assert.equal(errorMessage(cyclic), "connection lost")
})
