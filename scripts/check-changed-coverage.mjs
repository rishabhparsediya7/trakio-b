import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const base = process.env.COVERAGE_BASE || "origin/main"
const diff = execFileSync(
  "git",
  ["diff", "--unified=0", base, "HEAD", "--", "src"],
  { encoding: "utf8" }
)
const changed = new Map()
let file
for (const row of diff.split("\n")) {
  if (row.startsWith("+++ b/")) {
    file = row.slice(6)
    if (!file.endsWith(".ts") && !file.endsWith(".tsx")) file = null
  }
  const hunk = row.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/)
  if (!file || !hunk) continue
  const start = Number(hunk[1])
  const count = hunk[2] === undefined ? 1 : Number(hunk[2])
  if (!changed.has(file)) changed.set(file, new Set())
  for (let line = start; line < start + count; line++) {
    changed.get(file).add(line)
  }
}

const report = JSON.parse(readFileSync("coverage/coverage-final.json", "utf8"))
const missed = []
let statements = 0
let branches = 0
let functions = 0
for (const [path, lines] of changed) {
  const source = readFileSync(path, "utf8").split("\n")
  const coverage = report[resolve(path)]
  if (!coverage) {
    console.warn(`${path}: no coverage data; skipped (integration subprocess)`)
    continue
  }
  const executable = (line) =>
    lines.has(line) &&
    source[line - 1]?.trim() &&
    !source[line - 1].trim().startsWith("//") &&
    !source[line - 1].trim().startsWith("*")
  for (const [id, loc] of Object.entries(coverage.statementMap)) {
    const line = loc.start.line
    if (!executable(line)) continue
    statements++
    if (!coverage.s[id]) missed.push(`${path}:${line} statement`)
  }
  for (const [id, branch] of Object.entries(coverage.branchMap)) {
    const line = branch.loc.start.line
    if (!executable(line)) continue
    for (const [index, count] of coverage.b[id].entries()) {
      branches++
      if (!count) missed.push(`${path}:${line} branch ${index + 1}`)
    }
  }
  for (const [id, fn] of Object.entries(coverage.fnMap)) {
    const line = fn.loc.start.line
    if (!executable(line)) continue
    functions++
    if (!coverage.f[id]) missed.push(`${path}:${line} function`)
  }
}
console.log(
  `Changed code coverage from ${base}: ${statements} statements, ${branches} branches, ${functions} functions checked`
)
if (missed.length) {
  console.error(`Uncovered changed code:\n${missed.join("\n")}`)
  process.exitCode = 1
}
