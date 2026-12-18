// Downloads the model behind category guesses (34 MB, MIT licence) into
// models/bge-small, or into the folder given. It is pinned to one version and
// checked, so what runs is exactly what was measured.
import { createHash } from "node:crypto"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"

const FROM =
  "https://huggingface.co/Xenova/bge-small-en-v1.5/resolve/ea104dacec62c0de699686887e3f920caeb4f3e3"
const FILES = {
  "tokenizer.json":
    "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66",
  "onnx/model_quantized.onnx":
    "6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4",
}

const to =
  process.argv[2] ?? path.join(import.meta.dirname, "../models/bge-small")
await mkdir(to, { recursive: true })
for (const [file, sha256] of Object.entries(FILES)) {
  const response = await fetch(`${FROM}/${file}`)
  if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`)
  const data = Buffer.from(await response.arrayBuffer())
  if (createHash("sha256").update(data).digest("hex") !== sha256) {
    throw new Error(`${file} isn't the expected version`)
  }
  await writeFile(path.join(to, path.basename(file)), data)
  console.log(`${path.basename(file)} ${(data.length / 1e6).toFixed(1)} MB`)
}
