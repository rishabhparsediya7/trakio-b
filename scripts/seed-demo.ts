/**
 * Fills one real account with demo friends, groups, splits, payments and
 * spending, so every screen has something to show.
 *
 *   yarn seed:demo                 the only real account in the database
 *   yarn seed:demo --email a@b.c   a chosen account
 *   yarn seed:demo --reset         remove everything this script added
 *
 * Demo people use @demo.trakio.test addresses and can't sign in. Nothing is
 * emailed or pushed: rows are written straight to the database from .env.
 */
import { and, eq, inArray, like, or, sql } from "drizzle-orm"
import { db } from "../src/db"
import {
  activityLogs,
  expenses,
  expenseHistory,
  provisionalEntries,
  friends,
  groupDepartures,
  groupMembers,
  groups,
  notifications,
  settlements,
  splitExpenseParticipants,
  splitExpenses,
  userFinancialSummary,
  users,
} from "../src/db/schema"

const DOMAIN = "@demo.trakio.test"
const args = process.argv.slice(2)
const flag = (name: string) => args.includes(name)
const option = (name: string) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

// ---- Dates ---------------------------------------------------------------

const now = new Date()
/** A date in an earlier month: day of month, months back, hour. */
const day = (date: number, monthOffset = -1, hour = 19) =>
  new Date(
    now.getFullYear(),
    now.getMonth() + monthOffset,
    date,
    hour
  ).toISOString()
const daysAgo = (n: number, hour = 12) => {
  const d = new Date(now)
  d.setDate(d.getDate() - n)
  d.setHours(hour, 0, 0, 0)
  return d.toISOString()
}

// ---- Money ----------------------------------------------------------------

/** Equal shares in rupees that add up exactly, like the server's split. */
const equalShares = (total: number, count: number) => {
  const paise = Math.round(total * 100)
  const base = Math.floor(paise / count)
  return Array.from(
    { length: count },
    (_, i) => (base + (i < paise - base * count ? 1 : 0)) / 100
  )
}

const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`

// ---- People ---------------------------------------------------------------

const PEOPLE = [
  { key: "bela", first: "Bela", last: "Shah" },
  { key: "chirag", first: "Chirag", last: "Rao" },
  { key: "dev", first: "Dev", last: "Mehta" },
  { key: "esha", first: "Esha", last: "Nair" },
  { key: "farah", first: "Farah", last: "Khan", invited: true },
] as const

type Key = (typeof PEOPLE)[number]["key"] | "me"

// Personal spending added for you; --reset removes these exact rows.
// `ago` counts days back from today; `date` is a day of last month.
const PERSONAL: {
  what: string
  amount: number
  cat: string
  ago?: number
  date?: number
}[] = [
  { what: "Electricity bill", amount: 1200, cat: "Bills", ago: 2 },
  { what: "Movie", amount: 499, cat: "Entertainment", ago: 1 },
  { what: "Uber to office", amount: 340, cat: "Transportation", ago: 0 },
  { what: "Groceries", amount: 861, cat: "Food", ago: 1 },
  { what: "New headphones", amount: 2499, cat: "Shopping", date: 26 },
  { what: "Groceries", amount: 1240, cat: "Food", date: 14 },
  { what: "Metro card", amount: 500, cat: "Transportation", date: 20 },
]

async function reset() {
  const demo = await db
    .select({ id: users.id })
    .from(users)
    .where(like(users.email, `%${DOMAIN}`))
  const ids = demo.map((u) => u.id)
  if (ids.length === 0) {
    console.log("No demo data to remove.")
    return
  }
  // Groups and splits that involve demo people go too, including ones you made.
  const groupRows = await db
    .selectDistinct({ id: groupMembers.groupId })
    .from(groupMembers)
    .where(inArray(groupMembers.userId, ids))
  const splitRows = await db
    .selectDistinct({ id: splitExpenseParticipants.splitExpenseId })
    .from(splitExpenseParticipants)
    .where(inArray(splitExpenseParticipants.userId, ids))
  await db.transaction(async (tx) => {
    const demoInvitations = or(
      inArray(provisionalEntries.inviteeId, ids),
      inArray(provisionalEntries.inviterId, ids)
    )
    await tx.delete(expenseHistory).where(
      inArray(
        expenseHistory.expenseId,
        tx
          .select({ id: provisionalEntries.entryId })
          .from(provisionalEntries)
          .where(and(eq(provisionalEntries.kind, "expense"), demoInvitations))
      )
    )
    await tx.delete(provisionalEntries).where(demoInvitations)
    if (splitRows.length)
      await tx.delete(splitExpenses).where(
        inArray(
          splitExpenses.id,
          splitRows.map((r) => r.id)
        )
      )
    if (groupRows.length) {
      const groupIds = groupRows.map((row) => row.id)
      await tx
        .delete(groupDepartures)
        .where(inArray(groupDepartures.groupId, groupIds))
      await tx.delete(groups).where(inArray(groups.id, groupIds))
    }
    await tx
      .delete(notifications)
      .where(sql`${notifications.data} LIKE ${"%demo-seed%"}`)
    for (const p of PERSONAL) {
      await tx
        .delete(expenses)
        .where(
          and(
            eq(expenses.description, p.what),
            eq(expenses.amount, p.amount.toFixed(2))
          )
        )
    }
    await tx.delete(users).where(inArray(users.id, ids))
  })
  console.log(
    `Removed ${ids.length} demo people and everything shared with them.`
  )
}

async function seed() {
  // ---- Whose account -------------------------------------------------------
  const email = option("--email")
  const candidates = await db
    .select({
      id: users.id,
      email: users.email,
      firstName: users.firstName,
      lastName: users.lastName,
    })
    .from(users)
    .where(
      email
        ? sql`LOWER(${users.email}) = ${email.toLowerCase()}`
        : and(
            eq(users.isPlaceholder, false),
            sql`${users.email} NOT LIKE ${`%${DOMAIN}`}`
          )
    )
  if (candidates.length !== 1) {
    console.error(
      candidates.length === 0
        ? "No matching account. Sign in to the app once, or pass --email."
        : `Found ${candidates.length} accounts. Pick one with --email.`
    )
    process.exit(1)
  }
  const me = candidates[0]
  const [already] = await db
    .select({ id: users.id })
    .from(users)
    .where(like(users.email, `%${DOMAIN}`))
    .limit(1)
  if (already) {
    console.error(
      "Demo data is already there. Run with --reset first to start over."
    )
    process.exit(1)
  }

  const categories = await db.execute(sql`SELECT id, name FROM category`)
  const catId = (name: string) =>
    (categories.rows as { id: number; name: string }[]).find((c) =>
      c.name.toLowerCase().startsWith(name.toLowerCase())
    )?.id ?? null

  await db.transaction(async (tx) => {
    // ---- People ------------------------------------------------------------
    const id: Record<Key, string> = { me: me.id } as Record<Key, string>
    const nameOf: Record<string, string> = {
      [me.id]: `${me.firstName} ${me.lastName}`.trim(),
    }
    for (const p of PEOPLE) {
      const [row] = await tx
        .insert(users)
        .values({
          firstName: p.first,
          lastName: p.last,
          email: `${p.key}${DOMAIN}`,
          // Not a bcrypt hash, so nobody can sign in as a demo person.
          passwordHash: "demo-no-login",
          provider: "invited" in p && p.invited ? "invited" : "demo",
          isEmailVerified: !("invited" in p && p.invited),
          isPlaceholder: "invited" in p && !!p.invited,
        })
        .returning({ id: users.id })
      id[p.key] = row.id
      nameOf[row.id] = `${p.first} ${p.last}`
    }

    // Friends both ways; Esha has asked and is waiting for you.
    for (const k of ["bela", "chirag", "dev"] as const) {
      await tx
        .insert(friends)
        .values([
          { userId: id.me, friendId: id[k], status: "accepted" },
          { userId: id[k], friendId: id.me, status: "accepted" },
        ])
        .onConflictDoNothing()
    }
    await tx
      .insert(friends)
      .values({ userId: id.esha, friendId: id.me, status: "pending" })

    await tx
      .insert(friends)
      .values({ userId: id.me, friendId: id.farah, status: "pending" })
      .onConflictDoNothing()

    // ---- Helpers -----------------------------------------------------------
    const log = (values: typeof activityLogs.$inferInsert) =>
      tx.insert(activityLogs).values(values)

    const makeGroup = async (
      name: string,
      type: string,
      creator: Key,
      members: Key[],
      at: string
    ) => {
      const [g] = await tx
        .insert(groups)
        .values({
          name,
          type,
          createdByUser: id[creator],
          createdAt: at,
          updatedAt: at,
        })
        .returning({ id: groups.id })
      await tx
        .insert(groupMembers)
        .values(
          members.map((m) => ({ groupId: g.id, userId: id[m], createdAt: at }))
        )
      await log({
        userId: id[creator],
        groupId: g.id,
        action: "group_created",
        description: `Created ${name}`,
        createdAt: at,
      })
      return g.id
    }

    const split = async (o: {
      what: string
      total: number
      cat: string
      payer: Key
      among: Key[]
      at: string
      group?: string
    }) => {
      const shares = equalShares(o.total, o.among.length)
      const [e] = await tx
        .insert(splitExpenses)
        .values({
          createdBy: id[o.payer],
          paidBy: id[o.payer],
          description: o.what,
          totalAmount: o.total.toFixed(2),
          category: catId(o.cat),
          groupId: o.group ?? null,
          splitType: "equal",
          expenseDate: o.at,
          createdAt: o.at,
          updatedAt: o.at,
        })
        .returning({ id: splitExpenses.id })
      await tx.insert(splitExpenseParticipants).values(
        o.among.map((k, i) => ({
          splitExpenseId: e.id,
          userId: id[k],
          amountOwed: shares[i].toFixed(2),
          isPayer: k === o.payer,
          createdAt: o.at,
        }))
      )
      if (!o.group && o.among.includes("farah")) {
        await tx.insert(provisionalEntries).values({
          kind: "expense",
          entryId: e.id,
          inviteeId: id.farah,
          inviterId: id.me,
        })
        await tx.insert(expenseHistory).values({
          expenseId: e.id,
          action: "created",
          version: 1,
          performedBy: id[o.payer],
          createdAt: o.at,
          snapshot: {
            description: o.what,
            totalAmount: o.total,
            paidBy: id[o.payer],
            createdBy: id[o.payer],
            createdAt: o.at,
            expenseDate: o.at,
            categoryId: catId(o.cat),
            splitType: "equal",
            participants: o.among.map((k, i) => ({
              userId: id[k],
              amountOwed: shares[i],
              value: null,
            })),
          },
        })
      }
      await log({
        userId: id[o.payer],
        groupId: o.group ?? null,
        audience: o.group ? [] : o.among.map((k) => id[k]),
        splitExpenseId: e.id,
        action: "expense_created",
        description: `Added ${o.what} (${rupees(o.total)})`,
        metadata: JSON.stringify({
          expenseId: e.id,
          description: o.what,
          totalAmount: o.total,
          paidBy: id[o.payer],
        }),
        createdAt: o.at,
      })
    }

    const pay = async (
      payer: Key,
      payee: Key,
      amount: number,
      at: string,
      group?: string
    ) => {
      const [s] = await tx
        .insert(settlements)
        .values({
          groupId: group ?? null,
          createdBy: id[payer],
          payerId: id[payer],
          payeeId: id[payee],
          amount: amount.toFixed(2),
          settledAt: at,
        })
        .returning({ batchId: settlements.batchId })
      await log({
        userId: id[payer],
        groupId: group ?? null,
        audience: group ? [] : [id[payer], id[payee]],
        action: "settlement_created",
        description: `${nameOf[id[payer]]} paid ${nameOf[id[payee]]} ${rupees(amount)}`,
        metadata: JSON.stringify({
          batchId: s.batchId,
          payerId: id[payer],
          payeeId: id[payee],
          amount,
        }),
        createdAt: at,
      })
    }

    // ---- Goa trip: people owe you -------------------------------------------
    const goa = await makeGroup(
      "Goa Trip",
      "trip",
      "me",
      ["me", "bela", "chirag"],
      daysAgo(3, 9)
    )
    await split({
      what: "Hotel",
      total: 6000,
      cat: "Transportation",
      payer: "me",
      among: ["me", "bela", "chirag"],
      at: daysAgo(2, 11),
      group: goa,
    })
    await split({
      what: "Beach dinner",
      total: 1800,
      cat: "Food",
      payer: "chirag",
      among: ["me", "bela", "chirag"],
      at: daysAgo(2, 21),
      group: goa,
    })
    await split({
      what: "Scooters",
      total: 900,
      cat: "Transportation",
      payer: "bela",
      among: ["me", "bela", "chirag"],
      at: daysAgo(1, 10),
      group: goa,
    })
    await split({
      what: "Snacks",
      total: 600,
      cat: "Food",
      payer: "me",
      among: ["me", "bela", "chirag"],
      at: daysAgo(1, 16),
      group: goa,
    })
    await pay("chirag", "me", 500, daysAgo(0, 9), goa)

    // ---- Flat 302: you owe Dev -----------------------------------------------
    const flat = await makeGroup(
      "Flat 302",
      "home",
      "dev",
      ["me", "dev"],
      day(1, -1, 10)
    )
    await split({
      what: "Groceries",
      total: 1200,
      cat: "Food",
      payer: "dev",
      among: ["me", "dev"],
      at: day(18, -1, 18),
      group: flat,
    })
    await split({
      what: "Wi-Fi",
      total: 1200,
      cat: "Bills",
      payer: "me",
      among: ["me", "dev"],
      at: day(25, -1, 9),
      group: flat,
    })
    await split({
      what: "Electricity",
      total: 2960,
      cat: "Bills",
      payer: "dev",
      among: ["me", "dev"],
      at: daysAgo(2, 9),
      group: flat,
    })

    // ---- Office lunch: all settled --------------------------------------------
    const office = await makeGroup(
      "Office lunch",
      "work",
      "esha",
      ["me", "esha", "dev", "chirag"],
      day(10, -1, 13)
    )
    await split({
      what: "Team thali",
      total: 1200,
      cat: "Food",
      payer: "esha",
      among: ["me", "esha", "dev", "chirag"],
      at: day(22, -1, 13),
      group: office,
    })
    await pay("me", "esha", 300, day(24, -1, 10), office)
    await pay("chirag", "esha", 300, day(24, -1, 11), office)
    await pay("dev", "esha", 300, day(25, -1, 12), office)

    // ---- Just you two -----------------------------------------------------------
    await split({
      what: "Dinner",
      total: 720,
      cat: "Food",
      payer: "me",
      among: ["me", "bela"],
      at: daysAgo(1, 21),
    })
    await split({
      what: "Concert tickets",
      total: 3000,
      cat: "Entertainment",
      payer: "me",
      among: ["me", "farah"],
      at: daysAgo(0, 8),
    })

    // ---- Your own money ---------------------------------------------------------
    await tx.insert(expenses).values(
      PERSONAL.map((p) => ({
        userId: id.me,
        amount: p.amount.toFixed(2),
        description: p.what,
        categoryId: catId(p.cat),
        expenseDate:
          p.ago !== undefined ? daysAgo(p.ago, 12) : day(p.date ?? 1, -1, 12),
        paymentMethodId: 1,
      }))
    )
    const month = now.getMonth() + 1
    const year = now.getFullYear()
    await tx
      .insert(userFinancialSummary)
      .values({
        userId: id.me,
        month,
        year,
        budget: "20000.00",
        totalIncome: "50000.00",
      })
      .onConflictDoUpdate({
        target: [
          userFinancialSummary.userId,
          userFinancialSummary.month,
          userFinancialSummary.year,
        ],
        set: { budget: "20000.00", totalIncome: "50000.00" },
      })

    // ---- Inbox -----------------------------------------------------------------
    await tx.insert(notifications).values([
      {
        userId: id.me,
        type: "reminder",
        title: "Payment reminder",
        body: `You owe ${nameOf[id.dev]} ${rupees(1480)}`,
        data: JSON.stringify({
          type: "reminder",
          senderId: id.dev,
          source: "demo-seed",
        }),
        createdAt: daysAgo(1, 10),
      },
      {
        userId: id.me,
        type: "splink_request",
        title: "New Friend Request",
        body: `${nameOf[id.esha]} sent you a Splink request`,
        data: JSON.stringify({
          type: "splink_request",
          senderId: id.esha,
          source: "demo-seed",
        }),
        createdAt: daysAgo(0, 9),
      },
    ])
    // A few things count as new since you last looked.
    await tx
      .update(users)
      .set({ activitySeenAt: daysAgo(2, 12) })
      .where(eq(users.id, id.me))
  })

  console.log(
    `Seeded demo data for ${me.firstName}. Pull down to refresh the app.`
  )
}

;(flag("--reset") ? reset() : seed())
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
