import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm"
import { db } from "../db"
import { groupDepartures, groupMembers, groups, users } from "../db/schema"
import { getIO } from "../socket"
import { HttpError } from "../utils/http"
import { toRupees } from "../utils/money"
import { sendGroupInviteEmail } from "../utils/sendMail"
import { csvCell } from "../utils/text"
import ActivityService from "./activityService"
import { Debt, debtsOf, getGroupLines, netsOf } from "./balanceService"
import GroupChatService from "./groupChatService"
import { getName, getPeople, getRelations } from "./peopleService"
import { lockDirectLedger } from "./directInvitations"
import { requireCompatibleRoster } from "./relationshipService"
import { logError } from "../utils/error"
import {
  lockGroup,
  openDeparture,
  readGroup,
  visibleExpense,
} from "./groupHistory"
import SplitService from "./splitService"

interface GroupFields {
  name?: string
  description?: string
  image?: string
  type?: string
  simplifyDebts?: boolean
}

const toFields = ({
  name,
  description,
  image,
  type,
  simplifyDebts,
}: GroupFields) => ({ name, description, image, type, simplifyDebts })

const involving = (debts: Debt[], userId: string) =>
  debts.filter((debt) => debt.from === userId || debt.to === userId)

/** A person's side of the debts, as [other person, rupees they owe you]. */
const yourSide = (debts: Debt[], userId: string) =>
  involving(debts, userId).map((debt) => ({
    userId: debt.from === userId ? debt.to : debt.from,
    amount: toRupees(debt.to === userId ? debt.paise : -debt.paise),
  }))

const getMemberIds = async (groupId: string) =>
  (
    await db
      .select({ userId: groupMembers.userId })
      .from(groupMembers)
      .where(eq(groupMembers.groupId, groupId))
      .orderBy(asc(groupMembers.createdAt), asc(groupMembers.id))
  ).map((row) => row.userId)

/** Puts people in, or takes them out of, the group's live chat room. */
const updateRoom = (
  groupId: string,
  userIds: string[],
  change: "join" | "leave"
) => {
  for (const id of userIds) {
    const socket = getIO().in(`user:${id}`)
    if (change === "join") socket.socketsJoin(`group:${groupId}`)
    else socket.socketsLeave(`group:${groupId}`)
  }
}

class GroupService {
  /** Every group someone is in, with where they stand and the latest entry. */
  async list(userId: string) {
    const past = await db
      .select()
      .from(groupDepartures)
      .where(openDeparture(userId))
      .orderBy(desc(groupDepartures.leftAt))
    const left = past.map(({ group, leftAt, memberIds }) => ({
      ...group,
      leftAt,
      memberCount: memberIds.length,
      members: [],
      balanceSummary: { youAreOwed: 0, youOwe: 0, net: 0 },
      yourDebts: [],
      isSettled: true,
      lastEntry: null,
    }))
    const mine = await db
      .select({ group: groups })
      .from(groupMembers)
      .innerJoin(groups, eq(groups.id, groupMembers.groupId))
      .where(eq(groupMembers.userId, userId))
    const ids = mine.map((row) => row.group.id)
    if (ids.length === 0) return left

    const [members, lines, latest] = await Promise.all([
      db
        .select({ groupId: groupMembers.groupId, userId: groupMembers.userId })
        .from(groupMembers)
        .where(inArray(groupMembers.groupId, ids)),
      getGroupLines(ids),
      SplitService.latestByGroup(ids, userId),
    ])
    const debts = new Map(
      mine.map(({ group }) => [
        group.id,
        debtsOf(lines.get(group.id)!, group.simplifyDebts),
      ])
    )
    const people = await getPeople([
      ...members.map((row) => row.userId),
      ...[...debts.values()].flat().flatMap((debt) => [debt.from, debt.to]),
      ...[...latest.values()].map((entry) => entry.paidBy),
    ])

    const active = mine
      .map(({ group }) => {
        const yours = yourSide(debts.get(group.id)!, userId)
        const sum = (amounts: number[]) =>
          toRupees(Math.round(amounts.reduce((a, b) => a + b * 100, 0)))
        const entry = latest.get(group.id)
        const groupPeople = members
          .filter((row) => row.groupId === group.id)
          .map((row) => people.get(row.userId)!)
        return {
          ...group,
          leftAt: null,
          memberCount: groupPeople.length,
          members: groupPeople.map(({ id, name, profilePicture }) => ({
            id,
            name,
            profilePicture,
          })),
          balanceSummary: {
            youAreOwed: sum(yours.map((d) => Math.max(0, d.amount))),
            youOwe: sum(yours.map((d) => Math.max(0, -d.amount))),
            net: sum(yours.map((d) => d.amount)),
          },
          yourDebts: yours.map((debt) => ({
            ...debt,
            name: people.get(debt.userId)?.name ?? "Someone",
          })),
          isSettled: debts.get(group.id)!.length === 0,
          lastEntry: entry
            ? { ...entry, paidByName: people.get(entry.paidBy)?.name }
            : null,
        }
      })
      .sort((a, b) =>
        String(b.lastEntry?.date ?? b.createdAt).localeCompare(
          String(a.lastEntry?.date ?? a.createdAt)
        )
      )
    return [...active, ...left.filter((g) => !ids.includes(g.id))]
  }

  /** Everything the group screen needs except the entries themselves. */
  async details(groupId: string, userId: string) {
    const {
      group,
      leftAt,
      memberIds: formerRoster,
    } = await readGroup(groupId, userId)
    const scope = sql`e.group_id = ${groupId} AND ${visibleExpense(userId, sql`e`)}`
    const [memberIds, lineMap, { rows: paid }, { rows: categories }] =
      await Promise.all([
        formerRoster ?? getMemberIds(groupId),
        getGroupLines([groupId], db, leftAt ? userId : undefined),
        db.execute(sql`
          SELECT person.id AS "userId",
                 COALESCE(SUM(person.paid), 0)::float8 AS paid,
                 COALESCE(SUM(person.share), 0)::float8 AS share
          FROM (
            SELECT paid_by AS id, total_amount AS paid, 0 AS share
            FROM "splitExpenses" e WHERE ${scope}
            UNION ALL
            SELECT p.user_id, 0, p.amount_owed FROM "splitExpenseParticipants" p
            JOIN "splitExpenses" e ON e.id = p.split_expense_id
            WHERE ${scope}
          ) person GROUP BY person.id
        `),
        db.execute(sql`
          SELECT c.id AS "categoryId", COALESCE(c.name, 'Others') AS name,
                 SUM(e.total_amount)::float8 AS amount
          FROM "splitExpenses" e LEFT JOIN category c ON c.id = e.category
          WHERE ${scope}
          GROUP BY c.id, c.name ORDER BY amount DESC
        `),
      ])
    const lines = lineMap.get(groupId)!
    const nets = netsOf(lines)
    const debts = debtsOf(lines, group.simplifyDebts)
    // Include anyone with a legacy outstanding balance.
    const everyone = [
      ...memberIds,
      ...[...nets].filter(([, net]) => net !== 0).map(([id]) => id),
    ]
    const [people, relations] = await Promise.all([
      getPeople([...everyone, ...(paid as any[]).map((row) => row.userId)]),
      getRelations(userId),
    ])
    const perMember = (paid as any[]).map((row) => ({
      ...row,
      name: people.get(row.userId)?.name ?? "Someone",
    }))
    const you = perMember.find((row) => row.userId === userId)

    return {
      ...group,
      leftAt,
      members: [...new Set(everyone)].map((id) => ({
        ...people.get(id)!,
        isMember: memberIds.includes(id),
        relation: relations.get(id) ?? null,
        net: toRupees(nets.get(id) ?? 0),
      })),
      debts: debts.map(({ from, to, paise }) => ({
        from,
        fromName: people.get(from)?.name ?? "Someone",
        to,
        toName: people.get(to)?.name ?? "Someone",
        amount: toRupees(paise),
      })),
      paymentsNeeded: {
        simplified: debtsOf(lines, true).length,
        direct: debtsOf(lines, false).length,
      },
      canLeave: !leftAt && involving(debts, userId).length === 0,
      totals: {
        spent: (categories as any[]).reduce((sum, c) => sum + c.amount, 0),
        youPaid: you?.paid ?? 0,
        yourShare: you?.share ?? 0,
        byCategory: categories,
        perMember,
      },
    }
  }

  async create(
    userId: string,
    fields: GroupFields & { name: string; members?: string[] }
  ) {
    const others = [
      ...new Set((fields.members ?? []).filter((id) => id !== userId)),
    ]
    await this.requireUsers(others)
    const group = await db.transaction(async (tx) => {
      await lockDirectLedger(tx)
      await requireCompatibleRoster(tx, [userId, ...others])
      const [created] = await tx
        .insert(groups)
        .values({
          ...toFields(fields),
          name: fields.name,
          createdByUser: userId,
        })
        .returning()
      await tx.insert(groupMembers).values(
        [userId, ...others].map((id) => ({
          groupId: created.id,
          userId: id,
        }))
      )
      return created
    })
    updateRoom(group.id, [userId, ...others], "join")
    const actorName = await getName(userId)
    void this.emailNewMembers(group.name, actorName, others)
    await ActivityService.log({
      userId,
      groupId: group.id,
      action: "group_created",
      description: `Created ${group.name}`,
      push: {
        to: others,
        title: group.name,
        body: `${actorName} added you to ${group.name}`,
        type: "group",
        data: { groupId: group.id },
      },
    })
    return group
  }

  async update(groupId: string, fields: GroupFields, actorId: string) {
    return db.transaction(async (tx) => {
      await lockGroup(tx, groupId, actorId)
      const [group] = await tx
        .update(groups)
        .set({ ...toFields(fields), updatedAt: new Date().toISOString() })
        .where(eq(groups.id, groupId))
        .returning()
      return group
    })
  }

  async addMembers(groupId: string, members: string[], actorId: string) {
    await this.requireUsers(members)
    const added = await db.transaction(async (tx) => {
      await lockDirectLedger(tx)
      const { memberIds } = await lockGroup(tx, groupId, actorId)
      await requireCompatibleRoster(tx, [...memberIds, ...members])
      const ids = (
        await tx
          .insert(groupMembers)
          .values(members.map((userId) => ({ groupId, userId })))
          .onConflictDoNothing()
          .returning({ userId: groupMembers.userId })
      ).map((row) => row.userId)
      if (ids.length)
        await tx
          .update(groupDepartures)
          .set({ rejoinedAt: sql`clock_timestamp()` })
          .where(
            and(
              eq(groupDepartures.groupId, groupId),
              inArray(groupDepartures.userId, ids),
              isNull(groupDepartures.rejoinedAt)
            )
          )
      return ids
    })
    if (added.length === 0) return
    updateRoom(groupId, added, "join")

    const [[group], people] = await Promise.all([
      db
        .select({ name: groups.name })
        .from(groups)
        .where(eq(groups.id, groupId)),
      getPeople([actorId, ...added]),
    ])
    const names = added.map((id) => people.get(id)!.name).join(", ")
    const actorName = people.get(actorId)!.name
    void this.emailNewMembers(group.name, actorName, added)
    await ActivityService.log({
      userId: actorId,
      groupId,
      action: "member_added",
      description: `Added ${names}`,
      metadata: { members: added },
      push: {
        to: added,
        title: group.name,
        body: `${actorName} added you to ${group.name}`,
        type: "group",
        data: { groupId },
      },
    })
    await GroupChatService.addNote(
      groupId,
      actorId,
      "member_joined",
      `${names} joined the group`
    )
  }

  /** Leaving and being removed. Nobody goes while they still owe or are owed. */
  async removeMembers(groupId: string, members: string[], actorId: string) {
    const { leaving, staying } = await db.transaction(async (tx) => {
      await lockDirectLedger(tx)
      const { group, memberIds } = await lockGroup(tx, groupId, actorId)
      if (
        members.some((id) => id !== actorId) &&
        group.createdByUser !== actorId
      )
        throw new HttpError(403, "Not allowed")
      const lines = await getGroupLines([groupId], tx)
      const leaving = memberIds.filter((id) => members.includes(id))
      if (leaving.length === 0) throw new HttpError(400, "Not in this group")

      const debts = debtsOf(lines.get(groupId)!, group.simplifyDebts)
      if (leaving.some((id) => involving(debts, id).length > 0)) {
        throw new HttpError(400, "Settle all balances first")
      }
      const staying = memberIds.filter((id) => !leaving.includes(id))
      await tx.insert(groupDepartures).values(
        leaving.map((userId) => ({
          userId,
          groupId,
          memberIds,
          group,
        }))
      )
      await tx
        .delete(groupMembers)
        .where(
          and(
            eq(groupMembers.groupId, groupId),
            inArray(groupMembers.userId, leaving)
          )
        )
      if (staying.length && leaving.includes(group.createdByUser)) {
        // Someone always has to be able to manage the group.
        await tx
          .update(groups)
          .set({ createdByUser: staying[0] })
          .where(eq(groups.id, groupId))
      }
      return { leaving, staying }
    })
    updateRoom(groupId, leaving, "leave")
    if (staying.length === 0) return

    const names = [...(await getPeople(leaving)).values()]
      .map((p) => p.name)
      .join(", ")
    const left = leaving.length === 1 && leaving[0] === actorId
    await ActivityService.log({
      userId: actorId,
      groupId,
      action: "member_removed",
      description: left ? "Left the group" : `Removed ${names}`,
      metadata: { members: leaving },
    })
    await GroupChatService.addNote(
      groupId,
      actorId,
      "member_left",
      left ? `${names} left the group` : `${names} was removed`
    )
  }

  async deleteForMe(groupId: string, userId: string) {
    const hidden = await db
      .update(groupDepartures)
      .set({ deletedAt: sql`clock_timestamp()` })
      .where(and(openDeparture(userId), eq(groupDepartures.groupId, groupId)))
      .returning({ id: groupDepartures.groupId })
    if (!hidden.length)
      throw new HttpError(
        403,
        "Leave the group before deleting it for yourself"
      )
  }

  /** The whole group as a spreadsheet: one row per entry, one column per person. */
  async exportCsv(groupId: string, userId: string) {
    const { memberIds } = await readGroup(groupId, userId)
    const scope = sql`e.group_id = ${groupId} AND ${visibleExpense(userId, sql`e`)}`
    const entries = await SplitService.listEntries({
      userId,
      groupId,
      limit: 10000,
      offset: 0,
    })
    const { rows: shares } = await db.execute(sql`
      SELECT p.split_expense_id AS id, p.user_id AS "userId", p.amount_owed AS amount
      FROM "splitExpenseParticipants" p
      JOIN "splitExpenses" e ON e.id = p.split_expense_id
      WHERE ${scope}
    `)
    const shareOf = new Map(
      (shares as any[]).map((row) => [`${row.id}|${row.userId}`, row.amount])
    )
    const people = [
      ...(
        await getPeople([
          ...(memberIds ?? (await getMemberIds(groupId))),
          ...(shares as any[]).map((row) => row.userId),
        ])
      ).values(),
    ]
    const header = ["Date", "Type", "Description", "Category", "Paid by"]
    const table = [
      [
        ...header,
        "Paid to",
        "Amount",
        ...people.map((p) => `${p.name}'s share`),
      ],
      ...entries.map((entry) => [
        new Date(entry.date).toISOString().slice(0, 10),
        entry.kind,
        entry.description ?? "",
        entry.category ?? "",
        entry.paidByName,
        entry.paidToName ?? "",
        entry.amount.toFixed(2),
        ...people.map((p) => shareOf.get(`${entry.id}|${p.id}`) ?? ""),
      ]),
    ]
    return table.map((row) => row.map(csvCell).join(",")).join("\r\n")
  }

  private async emailNewMembers(
    groupName: string,
    inviterName: string,
    ids: string[]
  ) {
    if (!ids.length) return

    try {
      const recipients = await db
        .select({ email: users.email })
        .from(users)
        .where(
          and(
            inArray(users.id, ids),
            eq(users.isPlaceholder, true),
            isNull(users.deletedAt)
          )
        )
      const appUrl = process.env.APP_INVITE_URL || "https://trakio.app"

      // Membership has already been saved. A delivery failure shouldn't
      // affect the group operation or the invitations to other recipients.
      await Promise.all(
        recipients.map(({ email }) =>
          sendGroupInviteEmail({ email, inviterName, groupName, appUrl }).catch(
            (error) => logError("Group invitation email failed", error)
          )
        )
      )
    } catch (error) {
      logError("Could not look up group invitation recipients", error)
    }
  }

  private async requireUsers(ids: string[]) {
    if (ids.length === 0) return
    const found = await db
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.id, ids))
    if (found.length !== new Set(ids).size) {
      throw new HttpError(400, "Someone you picked no longer exists")
    }
  }
}

export default new GroupService()
