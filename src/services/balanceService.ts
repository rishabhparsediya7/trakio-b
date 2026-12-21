import { sql, SQL } from "drizzle-orm"
import { db } from "../db"
import { visibleDirectEntry, countDirectEntry } from "./directInvitations"
import {
  duringMembership,
  previouslySettled,
  visibleExpense,
} from "./groupHistory"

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
  closed?: boolean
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

const loadLines = async (
  scope: SQL,
  ex: Executor,
  historyOf?: string,
  viewer?: string
): Promise<Line[]> => {
  const { rows } = await ex.execute(sql`
    SELECT l.group_id AS "groupId", l.debtor, l.creditor,
           ROUND(SUM(l.amount) * 100)::bigint AS paise,
           ${previouslySettled(sql`l.group_id`, sql`l.recorded`, sql`l.debtor, l.creditor`)} AS closed
    FROM (
      SELECT e.group_id, p.user_id AS debtor, e.paid_by AS creditor, p.amount_owed AS amount, e.created_at AS recorded
      FROM "splitExpenseParticipants" p
      JOIN "splitExpenses" e ON e.id = p.split_expense_id
      WHERE p.user_id <> e.paid_by ${viewer ? sql`AND ${visibleDirectEntry(viewer, "expense", sql`e.id`)} AND ${countDirectEntry("expense", sql`e.id`, sql`p.user_id`, sql`e.paid_by`)}` : sql``} ${historyOf ? sql`AND ${visibleExpense(historyOf, sql`e`)}` : sql``}
      UNION ALL
      -- Paying someone is the same as them owing you that much.
      SELECT group_id, payee_id, payer_id, amount, settled_at FROM settlements s
      WHERE TRUE ${viewer ? sql`AND (s.group_id IS NOT NULL OR (${visibleDirectEntry(viewer, "payment", sql`s.batch_id`)} AND ${countDirectEntry("payment", sql`s.batch_id`, sql`s.payer_id`, sql`s.payee_id`)}))` : sql``} ${historyOf ? sql`AND ${duringMembership(historyOf, sql`s.group_id`, sql`s.settled_at`)}` : sql``}
    ) l
    WHERE ${scope}
    GROUP BY 1, 2, 3, 5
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
    pairs.set(key, (pairs.get(key) ?? 0) + (debtor === first ? paise : -paise))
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
  // A member who left with a zero net may have been the middle of a
  // simplified chain. Switching to direct payments must not revive their debts.
  const closed = lines.filter((line) => line.closed)
  if (!closed.length) return pairDebts(lines)
  return pairDebts([
    ...lines.filter((line) => !line.closed),
    ...simplifiedDebts(closed).map(({ from, to, paise }) => ({
      debtor: from,
      creditor: to,
      paise,
      groupId: lines[0].groupId,
    })),
  ])
}

/** Lines per group, keyed by group id. Groups with no entries get an empty list. */
export const getGroupLines = async (
  groupIds: string[],
  ex: Executor = db,
  historyOf?: string
) => {
  const byGroup = new Map<string, Line[]>(groupIds.map((id) => [id, []]))
  if (groupIds.length === 0) return byGroup
  const lines = await loadLines(
    sql`l.group_id IN (${idList(groupIds)})`,
    ex,
    historyOf
  )
  for (const line of lines) byGroup.get(line.groupId!)!.push(line)
  return byGroup
}

/** Departed groups stay in spending history but never in current balances. */
const groupsOf = (userId: string) => sql`
  SELECT "groupId" FROM "groupMembers" WHERE "userId" = ${userId}
`

/** Where someone stands with every other person, split by group. */
export const getPositions = async (userId: string, ex: Executor = db) => {
  const [lines, groupRows] = [
    await loadLines(
      sql`(l.group_id IS NULL AND (l.debtor = ${userId} OR l.creditor = ${userId}))
          OR l.group_id IN (${groupsOf(userId)})`,
      ex,
      undefined,
      userId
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
