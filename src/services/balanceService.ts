import { sql, SQL } from "drizzle-orm"
import { db } from "../db"

/**
 * The only place that works out who owes whom. Balances are never stored: they
 * are added up from expense shares and payments every time, so they can't drift
 * apart from the entries behind them.
 */

export type Executor =
  | typeof db
  | Parameters<Parameters<typeof db.transaction>[0]>[0]

/** `debtor` owes `creditor` this much, before anything is netted off. */
interface Line {
  groupId: string | null
  debtor: string
  creditor: string
  paise: number
}

export interface Debt {
  from: string
  to: string
  paise: number
}

/** One person's balance in one place. Above zero: they owe you. */
export interface Part {
  groupId: string | null
  groupName: string | null
  paise: number
}

const loadLines = async (scope: SQL, ex: Executor): Promise<Line[]> => {
  const { rows } = await ex.execute(sql`
    SELECT l.group_id AS "groupId", l.debtor, l.creditor,
           ROUND(SUM(l.amount) * 100)::bigint AS paise
    FROM (
      SELECT e.group_id, p.user_id AS debtor, e.paid_by AS creditor, p.amount_owed AS amount
      FROM "splitExpenseParticipants" p
      JOIN "splitExpenses" e ON e.id = p.split_expense_id
      WHERE p.user_id <> e.paid_by
      UNION ALL
      -- Paying someone is the same as them owing you that much.
      SELECT group_id, payee_id, payer_id, amount FROM settlements
    ) l
    WHERE ${scope}
    GROUP BY 1, 2, 3
  `)
  return rows.map((row: any) => ({ ...row, paise: Number(row.paise) }))
}

const idList = (ids: string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `
  )

export const netsOf = (lines: Line[]) => {
  const nets = new Map<string, number>()
  for (const { debtor, creditor, paise } of lines) {
    nets.set(creditor, (nets.get(creditor) ?? 0) + paise)
    nets.set(debtor, (nets.get(debtor) ?? 0) - paise)
  }
  return nets
}

/** Each pair's balance, netted against itself only. */
const pairDebts = (lines: Line[]): Debt[] => {
  const pairs = new Map<string, number>()
  for (const { debtor, creditor, paise } of lines) {
    const [first, second] = [debtor, creditor].sort()
    const key = `${first}|${second}`
    pairs.set(
      key,
      (pairs.get(key) ?? 0) + (debtor === first ? paise : -paise)
    )
  }
  return [...pairs].flatMap(([key, paise]) => {
    const [first, second] = key.split("|")
    if (paise > 0) return [{ from: first, to: second, paise }]
    if (paise < 0) return [{ from: second, to: first, paise: -paise }]
    return []
  })
}

/** The same nets with the fewest payments: biggest debtor pays biggest creditor. */
const simplifiedDebts = (lines: Line[]): Debt[] => {
  const people = [...netsOf(lines)].map(([id, net]) => ({ id, left: net }))
  const bySize = (
    a: { id: string; left: number },
    b: { id: string; left: number }
  ) => Math.abs(b.left) - Math.abs(a.left) || a.id.localeCompare(b.id)
  const creditors = people.filter((p) => p.left > 0).sort(bySize)
  const debtors = people.filter((p) => p.left < 0).sort(bySize)

  const debts: Debt[] = []
  for (let c = 0, d = 0; c < creditors.length && d < debtors.length; ) {
    const paise = Math.min(creditors[c].left, -debtors[d].left)
    debts.push({ from: debtors[d].id, to: creditors[c].id, paise })
    creditors[c].left -= paise
    debtors[d].left += paise
    if (creditors[c].left === 0) c++
    if (debtors[d].left === 0) d++
  }
  return debts
}

export const debtsOf = (lines: Line[], simplify: boolean): Debt[] => {
  if (simplify) return simplifiedDebts(lines)
  // Simplified payments can leave a circle (A to B to C to A) that cancels out.
  if ([...netsOf(lines).values()].every((net) => net === 0)) return []
  return pairDebts(lines)
}

/** Lines per group, keyed by group id. Groups with no entries get an empty list. */
export const getGroupLines = async (groupIds: string[], ex: Executor = db) => {
  const byGroup = new Map<string, Line[]>(groupIds.map((id) => [id, []]))
  if (groupIds.length === 0) return byGroup
  const lines = await loadLines(sql`l.group_id IN (${idList(groupIds)})`, ex)
  for (const line of lines) byGroup.get(line.groupId!)!.push(line)
  return byGroup
}

/** Groups someone belongs to, or still has entries in. */
const groupsOf = (userId: string) => sql`
  SELECT "groupId" FROM "groupMembers" WHERE "userId" = ${userId}
  UNION SELECT group_id FROM "splitExpenses" WHERE paid_by = ${userId} AND group_id IS NOT NULL
  UNION SELECT e.group_id FROM "splitExpenseParticipants" p
    JOIN "splitExpenses" e ON e.id = p.split_expense_id
    WHERE p.user_id = ${userId} AND e.group_id IS NOT NULL
  UNION SELECT group_id FROM settlements
    WHERE (payer_id = ${userId} OR payee_id = ${userId}) AND group_id IS NOT NULL
`

/** Where someone stands with every other person, split by group. */
export const getPositions = async (userId: string, ex: Executor = db) => {
  const [lines, groupRows] = [
    await loadLines(
      sql`(l.group_id IS NULL AND (l.debtor = ${userId} OR l.creditor = ${userId}))
          OR l.group_id IN (${groupsOf(userId)})`,
      ex
    ),
    (
      await ex.execute(sql`
        SELECT id, name, simplify_debts AS simplify FROM groups
        WHERE id IN (${groupsOf(userId)}) ORDER BY created_at
      `)
    ).rows as { id: string; name: string; simplify: boolean }[],
  ]

  const positions = new Map<string, Part[]>()
  const add = (
    debts: Debt[],
    groupId: string | null,
    groupName: string | null
  ) => {
    for (const { from, to, paise } of debts) {
      if (from !== userId && to !== userId) continue
      const other = from === userId ? to : from
      positions.set(other, [
        ...(positions.get(other) ?? []),
        { groupId, groupName, paise: to === userId ? paise : -paise },
      ])
    }
  }
  for (const { id, name, simplify } of groupRows) {
    add(
      debtsOf(
        lines.filter((line) => line.groupId === id),
        simplify
      ),
      id,
      name
    )
  }
  add(pairDebts(lines.filter((line) => line.groupId === null)), null, null)
  return positions
}

export const sumParts = (parts: Part[] = []) =>
  parts.reduce((total, part) => total + part.paise, 0)
