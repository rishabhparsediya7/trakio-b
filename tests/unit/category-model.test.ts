import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"
import { InferenceSession, Tensor } from "onnxruntime-node"

test("category model tokenizes input and declines a tied prediction", async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), "trakio-category-model-"))
  t.after(() => rm(folder, { recursive: true, force: true }))
  process.env.CATEGORY_MODEL_DIR = folder
  delete process.env.CATEGORY_MODEL
  const vocab = {
    "[CLS]": 1,
    "[SEP]": 2,
    "[UNK]": 3,
    lunch: 4,
    coffee: 5,
    pizza: 6,
    cafe: 7,
    sweet: 8,
    "##s": 9,
  }
  await writeFile(
    path.join(folder, "tokenizer.json"),
    JSON.stringify({ model: { vocab } })
  )
  const modelPath = path.join(folder, "model_quantized.onnx")
  await writeFile(modelPath, "")
  const seen: bigint[][] = []
  t.mock.method(InferenceSession, "create", async (filename: string) => {
    assert.equal(filename, modelPath)
    return {
      async run(feeds: Record<string, Tensor>) {
        const ids = [...(feeds.input_ids.data as BigInt64Array)]
        assert.equal(feeds.attention_mask.dims[1], ids.length)
        assert.ok(ids.length <= 48)
        seen.push(ids)
        const food = ids.some((id) => id >= 4n)
        const rows = Float32Array.from(
          ids.flatMap(() => (food ? [1, 0] : [0, 1]))
        )
        return {
          last_hidden_state: new Tensor("float32", rows, [1, ids.length, 2]),
        }
      },
    }
  })
  const { warmUpModel, askModel } = await import("../../src/category/model")
  const loading = warmUpModel()
  assert.equal(
    await askModel("lunch"),
    null,
    "Model loading should not delay guesses"
  )
  assert.ok(await loading)
  assert.equal(await askModel("Café sweets?"), "Food & Dining")
  assert.deepEqual(seen.at(-1), [1n, 7n, 8n, 9n, 3n, 2n])
  assert.equal(await askModel("unclassified"), null)
  assert.equal(await askModel("lunch ".repeat(80)), "Food & Dining")
  assert.equal(seen.at(-1)?.length, 48)
})
