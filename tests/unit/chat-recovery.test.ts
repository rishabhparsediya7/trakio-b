import assert from "node:assert/strict"
import test from "node:test"
import type { Request, Response } from "express"
import { saveRecoveryBackup } from "../../src/features/chat/recovery"

test("missing recovery request body is rejected before database access", async () => {
  let status = 0
  let body: unknown
  const response = {
    status(code: number) {
      status = code
      return this
    },
    json(value: unknown) {
      body = value
      return this
    },
  }
  await saveRecoveryBackup(
    { body: undefined } as Request,
    response as unknown as Response
  )
  assert.equal(status, 400)
  assert.deepEqual(body, { error: "Invalid recovery backup" })
})
