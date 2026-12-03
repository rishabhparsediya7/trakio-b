import { HttpError } from "./http"

// Sums are done in paise (whole numbers) so decimals can't drift.
export const toPaise = (rupees: unknown) => Math.round(Number(rupees) * 100)
export const toRupees = (paise: number) => paise / 100

export const formatRupees = (paise: number) => {
  const rupees = Math.abs(paise) / 100
  return `₹${rupees.toLocaleString(
    "en-IN",
    Number.isInteger(rupees) ? {} : { minimumFractionDigits: 2 }
  )}`
}

/**
 * Splits a total by weight so the parts always add up. Leftover paise go one
 * each to the people listed first.
 */
export const distribute = (total: number, weights: number[]) => {
  const sum = weights.reduce((a, b) => a + b, 0)
  if (sum <= 0) return weights.map(() => 0)
  const parts = weights.map((w) => Math.floor((total * w) / sum))
  let left = total - parts.reduce((a, b) => a + b, 0)
  for (let i = 0; left > 0; i = (i + 1) % parts.length) {
    if (weights[i] > 0) {
      parts[i] += 1
      left -= 1
    }
  }
  return parts
}

export const SPLIT_TYPES = [
  "equal",
  "exact",
  "percent",
  "shares",
  "adjust",
] as const
export type SplitType = (typeof SPLIT_TYPES)[number]

/**
 * What each person owes, in paise. `values` holds what was typed per person:
 * an amount (exact), a percent, a number of shares, or an extra on top of an
 * equal share (adjust). Equal ignores it.
 */
export const computeShares = (
  type: SplitType,
  total: number,
  values: number[]
): number[] => {
  const sum = values.reduce((a, b) => a + b, 0)
  if (type !== "adjust" && values.some((v) => v < 0)) {
    throw new HttpError(400, "Amounts can't be negative")
  }

  switch (type) {
    case "equal":
      return distribute(
        total,
        values.map(() => 1)
      )
    case "exact": {
      const parts = values.map(toPaise)
      if (parts.reduce((a, b) => a + b, 0) !== total) {
        throw new HttpError(400, "Shares must add up to the total")
      }
      return parts
    }
    case "percent": {
      const weights = values.map((v) => Math.round(v * 100))
      if (weights.reduce((a, b) => a + b, 0) !== 10000) {
        throw new HttpError(400, "Percentages must add up to 100")
      }
      return distribute(total, weights)
    }
    case "shares":
      if (sum <= 0) throw new HttpError(400, "Add at least one share")
      return distribute(
        total,
        values.map((v) => Math.round(v * 100))
      )
    case "adjust": {
      const extras = values.map(toPaise)
      const base = total - extras.reduce((a, b) => a + b, 0)
      if (base < 0) throw new HttpError(400, "Extras are more than the total")
      const parts = distribute(
        base,
        values.map(() => 1)
      ).map((part, i) => part + extras[i])
      if (parts.some((part) => part < 0)) {
        throw new HttpError(400, "A share can't be below zero")
      }
      return parts
    }
  }
}
