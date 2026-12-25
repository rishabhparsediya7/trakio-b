import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"

test("category model falls back when model assets cannot be loaded", async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), "trakio-category-error-"))
  t.after(() => rm(folder, { recursive: true, force: true }))
  process.env.CATEGORY_MODEL_DIR = folder
  delete process.env.CATEGORY_MODEL
  await writeFile(path.join(folder, "model_quantized.onnx"), "")
  const logged = t.mock.method(console, "error", () => {})
  const { warmUpModel, askModel } = await import("../../src/category/model")
  assert.equal(await warmUpModel(), null)
  assert.equal(await askModel("lunch"), null)
  assert.match(String(logged.mock.calls[0].arguments[0]), /failed to load/)
})
