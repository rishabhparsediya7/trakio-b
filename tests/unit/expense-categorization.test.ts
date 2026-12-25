import assert from "node:assert/strict"
import test from "node:test"
import { matchKeywords } from "../../src/category/keywords"
import { parseRawTextToDrafts } from "../../src/utils/expenseParser"

test("explicit categories handle accented brands, phrases, and ambiguous notes", () => {
  assert.equal(matchKeywords("Ámazon Prime"), "Entertainment")
  assert.equal(matchKeywords("car rent"), "Travel")
  assert.equal(matchKeywords("hotel and groceries"), null)
  assert.equal(matchKeywords("receipt"), null)
})

test("quick add extracts multiple expenses and ignores incomplete notes", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 3, 15, 12) })
  const drafts = parseRawTextToDrafts(
    "paid ₹120 on lunch yesterday; bus 45\n groceries 80, 20, unknown"
  )
  assert.deepEqual(
    drafts.map(({ description, amount }) => [description, amount]),
    [
      ["Lunch", 120],
      ["Bus", 45],
      ["Groceries", 80],
    ]
  )
  assert.equal(new Date(drafts[0].expenseDate).getDate(), 14)
  assert.equal(new Date(drafts[1].expenseDate).getDate(), 15)
})
