import assert from "node:assert/strict"
import type { TestContext } from "node:test"
import { and, eq, or } from "drizzle-orm"
import { testAuthApi } from "./testAuthApi"

interface FriendBalance {
  friendId: string
  name: string
  isFriend: boolean
  balance: number
  parts: { groupId: string | null; amount: number }[]
}

export async function accountDeletionFixture(t: TestContext) {
  const { db, schema, api, createVerifiedUser, login, expectRejectedPost } =
    await testAuthApi(t, async (app) => {
      app.use(
        "/api/account",
        (await import("../../src/routes/accountRouter")).default
      )
      app.use(
        "/api/friends",
        (await import("../../src/routes/friendRouter")).default
      )
      app.use(
        "/api/split",
        (await import("../../src/routes/splitRouter")).default
      )
    })
  const owner = await createVerifiedUser()
  const member = await createVerifiedUser()
  const [ownerSession, memberSession] = await Promise.all([
    login(owner.email, owner.password),
    login(member.email, member.password),
  ])
  const ownerId = owner.id
  const memberId = member.id

  await db
    .update(schema.users)
    .set({
      phoneNumber: "+910000000000",
      profilePicture: "https://images.example.invalid/profile",
      isPremium: true,
    })
    .where(eq(schema.users.id, ownerId))
  await db.insert(schema.expenses).values([
    {
      userId: ownerId,
      amount: "25.00",
      description: "Owner's private expense",
    },
    {
      userId: memberId,
      amount: "35.00",
      description: "Member's private expense",
    },
  ])
  await db.insert(schema.deviceTokens).values({
    userId: ownerId,
    token: "fixture-device",
    platform: "android",
  })
  await db.insert(schema.notifications).values({
    userId: ownerId,
    title: "Private notification",
    body: "Fixture",
  })
  await db.insert(schema.userFinancialSummary).values({
    userId: ownerId,
    month: 1,
    year: 2026,
    totalIncome: "1000.00",
    budget: "500.00",
  })
  await db.insert(schema.userPassphrases).values({
    userId: ownerId,
    cipherText: "fixture-ciphertext",
    iv: "fixture-iv",
  })
  await db.insert(schema.userKeys).values({
    userId: ownerId,
    publicKey: "public-key",
    encryptedPrivateKey: "private-backup",
    recoveryBackup: { version: 2, nonce: "nonce", ciphertext: "ciphertext" },
  })
  await db.insert(schema.otpTransactions).values({
    email: owner.email,
    otp: "000000",
    context: "forgot_password",
    expiresAt: "2000-01-01T00:00:00.000Z",
  })
  await db.insert(schema.friends).values([
    { userId: ownerId, friendId: memberId, status: "accepted" },
    { userId: memberId, friendId: ownerId, status: "accepted" },
  ])

  const [group] = await db
    .insert(schema.groups)
    .values({
      createdByUser: ownerId,
      name: "Goa trip",
      simplifyDebts: false,
    })
    .returning({ id: schema.groups.id })
  await db.insert(schema.groupMembers).values([
    { groupId: group.id, userId: ownerId },
    { groupId: group.id, userId: memberId },
  ])

  const [groupSplit, directSplit] = await db
    .insert(schema.splitExpenses)
    .values([
      {
        createdBy: ownerId,
        paidBy: ownerId,
        groupId: group.id,
        description: "Hotel",
        totalAmount: "300.00",
      },
      {
        createdBy: ownerId,
        paidBy: ownerId,
        description: "Lunch",
        totalAmount: "80.00",
      },
    ])
    .returning()
  await db.insert(schema.splitExpenseParticipants).values([
    {
      splitExpenseId: groupSplit.id,
      userId: ownerId,
      amountOwed: "150.00",
      isPayer: true,
    },
    { splitExpenseId: groupSplit.id, userId: memberId, amountOwed: "150.00" },
    {
      splitExpenseId: directSplit.id,
      userId: ownerId,
      amountOwed: "40.00",
      isPayer: true,
    },
    { splitExpenseId: directSplit.id, userId: memberId, amountOwed: "40.00" },
  ])
  const initialPayments = await db
    .insert(schema.settlements)
    .values([
      {
        payerId: memberId,
        payeeId: ownerId,
        groupId: group.id,
        amount: "40.00",
      },
      { payerId: memberId, payeeId: ownerId, amount: "10.00" },
    ])
    .returning()

  const ownerTables = {
    expenses: schema.expenses,
    devices: schema.deviceTokens,
    notifications: schema.notifications,
    budgets: schema.userFinancialSummary,
    passphrases: schema.userPassphrases,
    refreshTokens: schema.refreshTokens,
  }
  async function assertPersonalRecords(expectedCount: number) {
    for (const [name, table] of Object.entries(ownerTables)) {
      assert.equal(
        await db.$count(table, eq(table.userId, ownerId)),
        expectedCount,
        name
      )
    }
  }
  await assertPersonalRecords(1)

  async function remainingBalance() {
    const { status, body } = await api.request<{
      data: { people: FriendBalance[] }
    }>("GET", "/api/friends", { token: memberSession.token })
    assert.equal(status, 200)
    const entry = body.data.people.find(({ friendId }) => friendId === ownerId)
    assert.ok(entry, "The member should see the outstanding balance")
    assert.equal(entry.balance, -140)
    assert.deepEqual(
      new Map(entry.parts.map(({ groupId, amount }) => [groupId, amount])),
      new Map([
        [group.id, -110],
        [null, -30],
      ])
    )
    return entry
  }
  assert.equal((await remainingBalance()).isFriend, true)

  return {
    db,
    schema,
    api,
    owner,
    ownerSession,
    expectRejectedPost,
    async assertActive() {
      const [account] = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, ownerId))
      assert.equal(account.email, owner.email)
      assert.equal(account.deletedAt, null)
      await assertPersonalRecords(1)
    },
    async assertDeleted() {
      const [account] = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, ownerId))
      assert.ok(account.deletedAt)
      assert.equal(account.firstName, "Deleted")
      assert.equal(account.lastName, "user")
      assert.equal(account.email, `deleted-${ownerId}@deleted.invalid`)
      assert.equal(account.phoneNumber, null)
      assert.equal(account.profilePicture, null)
      assert.equal(account.provider, null)
      assert.equal(account.passwordHash, "!deleted")
      assert.equal(account.isEmailVerified, false)
      assert.equal(account.isPremium, false)

      await assertPersonalRecords(0)
      const [chatKey] = await db
        .select()
        .from(schema.userKeys)
        .where(eq(schema.userKeys.userId, ownerId))
      assert.equal(chatKey.publicKey, "public-key")
      assert.equal(chatKey.encryptedPrivateKey, "")
      assert.equal(chatKey.recoveryBackup, null)
      assert.equal(
        await db.$count(
          schema.otpTransactions,
          eq(schema.otpTransactions.email, owner.email)
        ),
        0
      )
      assert.equal(
        await db.$count(
          schema.friends,
          or(
            eq(schema.friends.userId, ownerId),
            eq(schema.friends.friendId, ownerId)
          )
        ),
        0
      )
      assert.equal(
        await db.$count(schema.expenses, eq(schema.expenses.userId, memberId)),
        1
      )
      await expectRejectedPost(
        "/api/auth/login",
        { email: owner.email, password: owner.password },
        400,
        "User not found"
      )
      await expectRejectedPost(
        "/api/auth/refresh",
        { refreshToken: ownerSession.refreshToken },
        401,
        "Invalid refresh token"
      )

      const entry = await remainingBalance()
      assert.equal(entry.name, "Deleted user")
      assert.equal(entry.isFriend, false)
      for (const split of [groupSplit, directSplit]) {
        const { status, body } = await api.request<{
          data: {
            totalAmount: number
            paidByName: string
            groupId: string | null
          }
        }>("GET", `/api/split/details/${split.id}`, {
          token: memberSession.token,
        })
        assert.equal(status, 200)
        assert.equal(body.data.totalAmount, Number(split.totalAmount))
        assert.equal(body.data.groupId, split.groupId)
        assert.equal(body.data.paidByName, "Deleted user")
      }
      const payments = await db
        .select()
        .from(schema.settlements)
        .where(
          and(
            eq(schema.settlements.payerId, memberId),
            eq(schema.settlements.payeeId, ownerId)
          )
        )
      assert.deepEqual(
        new Map(payments.map((payment) => [payment.id, payment])),
        new Map(initialPayments.map((payment) => [payment.id, payment]))
      )
    },
  }
}
