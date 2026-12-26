import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"
import { CategoryName, EXAMPLES } from "./examples"
import { logError } from "../utils/error"

/**
 * A small sentence model (bge-small-en-v1.5, 34 MB, MIT licence) that runs
 * inside the API, so notes never leave the server and guesses cost nothing.
 * It turns a note into a list of numbers; notes that mean similar things get
 * similar numbers. `yarn model:fetch` downloads it. Without the files, or with
 * CATEGORY_MODEL=off, the API works the same and guesses from keywords only.
 */
const FOLDER =
  process.env.CATEGORY_MODEL_DIR ??
  path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../models/bge-small"
  )
const MAX_TOKENS = 48
/** How far ahead the best category must be. Measured: about 9 in 10 are right. */
const MIN_LEAD = 0.04

type Vector = Float32Array
type Embed = (text: string) => Promise<Vector>

/** BERT's own way of cutting text into the pieces the model knows. */
const loadTokenizer = (file: string) => {
  const { model } = JSON.parse(fs.readFileSync(file, "utf8"))
  const vocab = new Map<string, number>(Object.entries(model.vocab))
  const id = (piece: string) => vocab.get(piece)!
  const pieces = (word: string) => {
    const ids: number[] = []
    for (let start = 0; start < word.length; ) {
      let end = word.length
      let found: number | undefined
      while (end > start) {
        found = vocab.get((start ? "##" : "") + word.slice(start, end))
        if (found !== undefined) break
        end--
      }
      if (found === undefined) return [id("[UNK]")]
      ids.push(found)
      start = end
    }
    return ids
  }
  return (text: string) => {
    const words =
      text
        .normalize("NFD")
        .replace(/\p{Mn}/gu, "")
        .toLowerCase()
        .match(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu) ?? []
    return [
      id("[CLS]"),
      ...words.flatMap(pieces).slice(0, MAX_TOKENS - 2),
      id("[SEP]"),
    ]
  }
}

const loadEmbedder = async (): Promise<Embed> => {
  const ort = await import("onnxruntime-node")
  const tokenize = loadTokenizer(path.join(FOLDER, "tokenizer.json"))
  // One thread and no memory pool: the server is small and notes are short.
  const session = await ort.InferenceSession.create(
    path.join(FOLDER, "model_quantized.onnx"),
    { intraOpNumThreads: 1, interOpNumThreads: 1, enableCpuMemArena: false }
  )
  const tensor = (values: number[]) =>
    new ort.Tensor("int64", BigInt64Array.from(values, BigInt), [
      1,
      values.length,
    ])
  return async (text) => {
    const ids = tokenize(text)
    const output = await session.run({
      input_ids: tensor(ids),
      attention_mask: tensor(ids.map(() => 1)),
      token_type_ids: tensor(ids.map(() => 0)),
    })
    const { data, dims } = output.last_hidden_state
    const [, count, size] = dims
    const sum = new Float32Array(size)
    for (let i = 0; i < count; i++) {
      for (let j = 0; j < size; j++)
        sum[j] += (data as Float32Array)[i * size + j]
    }
    const length = Math.hypot(...sum)
    return sum.map((value) => value / length)
  }
}

const similarity = (a: Vector, b: Vector) =>
  a.reduce((sum, value, i) => sum + value * b[i], 0)

let model: Promise<{
  embed: Embed
  examples: [CategoryName, Vector[]][]
} | null>
let ready = false

const load = async () => {
  if (
    process.env.CATEGORY_MODEL === "off" ||
    !fs.existsSync(path.join(FOLDER, "model_quantized.onnx"))
  ) {
    console.log("Category model is off: guessing from keywords only")
    return null
  }
  try {
    const embed = await loadEmbedder()
    const examples: [CategoryName, Vector[]][] = []
    for (const [category, notes] of Object.entries(EXAMPLES)) {
      const vectors: Vector[] = []
      for (const note of notes) vectors.push(await embed(note))
      examples.push([category as CategoryName, vectors])
    }
    ready = true
    console.log("Category model is ready")
    return { embed, examples }
  } catch (error) {
    logError("Category model failed to load", error)
    return null
  }
}

/** Starts loading in the background. Until it is done there are no guesses. */
export const warmUpModel = () => (model ??= load())

/** The category a note is closest to, or null when it isn't a clear win. */
export const askModel = async (note: string): Promise<CategoryName | null> => {
  const loaded = warmUpModel()
  if (!ready) return null
  const { embed, examples } = (await loaded)!
  const vector = await embed(note)
  const [best, next] = examples
    .map(([category, vectors]) => {
      // The three closest examples: one odd match can't decide alone.
      const top = vectors
        .map((example) => similarity(vector, example))
        .sort((a, b) => b - a)
        .slice(0, 3)
      return { category, score: top.reduce((a, b) => a + b, 0) / top.length }
    })
    .sort((a, b) => b.score - a.score)
  return best.score - next.score >= MIN_LEAD ? best.category : null
}
