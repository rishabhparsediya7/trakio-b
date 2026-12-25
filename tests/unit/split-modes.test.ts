import assert from "node:assert/strict"
import test from "node:test"
import { computeShares, type SplitType } from "../../src/utils/money"

const validCases: Array<{
  name: string
  mode: SplitType
  total: number
  values: number[]
  expected: number[]
}> = [
  {
    name: "equal split gives the extra paisa to the first participant",
    mode: "equal",
    total: 10_000,
    values: [0, 0, 0],
    expected: [3334, 3333, 3333],
  },
  {
    name: "exact split preserves entered rupee amounts",
    mode: "exact",
    total: 1001,
    values: [3.33, 6.68],
    expected: [333, 668],
  },
  {
    name: "percentage split preserves fractional weights and the full total",
    mode: "percent",
    total: 1001,
    values: [12.5, 37.5, 50],
    expected: [126, 375, 500],
  },
  {
    name: "weighted split skips zero shares when distributing the remainder",
    mode: "shares",
    total: 1001,
    values: [0, 1, 2],
    expected: [0, 334, 667],
  },
  {
    name: "adjusted split applies positive and negative extras to equal shares",
    mode: "adjust",
    total: 1000,
    values: [1, -0.5, 0],
    expected: [417, 267, 316],
  },
]

for (const { name, mode, total, values, expected } of validCases) {
  test(name, () => {
    const amounts = computeShares(mode, total, values)
    assert.deepEqual(amounts, expected)
    assert.equal(
      amounts.reduce((sum, amount) => sum + amount, 0),
      total
    )
  })
}

const invalidCases: Array<{
  name: string
  mode: SplitType
  total: number
  values: number[]
  message: string
}> = [
  {
    name: "exact split rejects a negative amount",
    mode: "exact",
    total: 1000,
    values: [-1, 11],
    message: "Amounts can't be negative",
  },
  {
    name: "exact split rejects a sum that misses the total by one paisa",
    mode: "exact",
    total: 1001,
    values: [3.33, 6.67],
    message: "Shares must add up to the total",
  },
  {
    name: "percentage split rejects weights that do not sum to 100",
    mode: "percent",
    total: 1000,
    values: [40, 50],
    message: "Percentages must add up to 100",
  },
  {
    name: "weighted split requires at least one positive share",
    mode: "shares",
    total: 1000,
    values: [0, 0],
    message: "Add at least one share",
  },
  {
    name: "adjusted split rejects extras greater than the total",
    mode: "adjust",
    total: 1000,
    values: [8, 3],
    message: "Extras are more than the total",
  },
  {
    name: "adjusted split rejects a negative final share",
    mode: "adjust",
    total: 1000,
    values: [-11, 0],
    message: "A share can't be below zero",
  },
]

for (const { name, mode, total, values, message } of invalidCases) {
  test(name, () => {
    assert.throws(() => computeShares(mode, total, values), {
      status: 400,
      message,
    })
  })
}
