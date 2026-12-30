import assert from "node:assert/strict"
import test from "node:test"
import { testRouteApi } from "../helpers/testRouteApi"

test("split receipts are discarded only after replacement or successful deletion", async (t) => {
  const { createUser, db, schema } = await testRouteApi(t, async (app) => {
    app.use("/split", (await import("../../src/routes/splitRouter")).default)
  })
  const { default: media } = await import("../../src/services/mediaService")
  const { default: splits } = await import("../../src/services/splitService")
  const upload = t.mock.method(media, "uploadBytes", async () => {})
  const remove = t.mock.method(media, "deleteFile", async () => {})
  t.mock.method(
    media,
    "getPresignedUrl",
    async (key: string) => "https://example.invalid/" + key
  )
  const a = await createUser("Meera")
  const b = await createUser("Amit")
  await db
    .insert(schema.friends)
    .values({ userId: a.id, friendId: b.id, status: "accepted" })
  const split = await splits.create(a.id, null, {
    description: "Dinner",
    totalAmount: 1000,
    category: 1,
    paidBy: a.id,
    splitType: "equal",
    participants: [a, b].map(({ id: userId }) => ({ userId })),
  })
  const path = "/split/" + split.id + "/receipt"
  function file() {
    const form = new FormData()
    form.append(
      "file",
      new Blob(["fixture"], { type: "application/pdf" }),
      "receipt.pdf"
    )
    return form
  }
  await a.request("POST", path, 400)
  const wrongType = new FormData()
  wrongType.append(
    "file",
    new Blob(["fixture"], { type: "text/plain" }),
    "receipt.txt"
  )
  await a.request("POST", path, 400, wrongType)
  await b.request("POST", path, 403, file())
  assert.equal(upload.mock.callCount(), 0)
  await a.request("POST", path, 200, file())
  const original = upload.mock.calls[0].arguments[0]
  assert.equal(remove.mock.callCount(), 0)
  assert.equal(
    (await splits.details(split.id, b.id)).receipt?.url,
    "https://example.invalid/" + original
  )
  await a.request("POST", path, 200, file())
  const replacement = upload.mock.calls[1].arguments[0]
  assert.notEqual(original, replacement)
  assert.deepEqual(remove.mock.calls[0].arguments, [original])
  await assert.rejects(splits.remove(split.id, a.id, 99), { status: 409 })
  assert.equal(remove.mock.callCount(), 1)
  // A failed replacement must only discard the new object, even when the
  // storage service times out after receiving the file.
  const { HttpError } = await import("../../src/utils/http")
  upload.mock.mockImplementationOnce(async () => {
    throw new HttpError(503, "Upload timed out")
  })
  remove.mock.mockImplementationOnce(async () => {
    throw new Error("Storage cleanup unavailable")
  })
  await a.request("POST", path, 503, file())
  assert.deepEqual(remove.mock.calls[1].arguments, [
    upload.mock.calls[2].arguments[0],
  ])
  assert.equal(
    (await splits.details(split.id, a.id)).receipt?.url,
    "https://example.invalid/" + replacement
  )
  await splits.remove(split.id, a.id, split.version)
  assert.deepEqual(remove.mock.calls[2].arguments, [replacement])
})
