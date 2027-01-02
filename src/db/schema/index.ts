import {
  pgTable,
  serial,
  varchar,
  unique,
  uuid,
  text,
  timestamp,
  boolean,
  foreignKey,
  numeric,
  integer,
  jsonb,
  primaryKey,
  check,
  smallint,
  index,
} from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"

export const category = pgTable("category", {
  id: serial().primaryKey().notNull(),
  name: varchar({ length: 100 }).notNull(),
})

export const users = pgTable(
  "users",
  {
    id: uuid()
      .default(sql`uuid_generate_v4()`)
      .primaryKey()
      .notNull(),
    firstName: varchar({ length: 100 }).notNull(),
    lastName: varchar({ length: 100 }).notNull(),
    email: varchar({ length: 150 }).notNull(),
    phoneNumber: varchar({ length: 15 }),
    passwordHash: text().notNull(),
    // Legacy: codes live in otpTransactions. Not read or written any more.
    otp: varchar({ length: 10 }),
    otpCreatedAt: timestamp({ withTimezone: true, mode: "string" }),
    otpExpiration: timestamp({ withTimezone: true, mode: "string" }),
    isEmailVerified: boolean().default(false),
    createdAt: timestamp({ withTimezone: true, mode: "string" }).default(
      sql`CURRENT_TIMESTAMP`
    ),
    updatedAt: timestamp({ withTimezone: true, mode: "string" }).default(
      sql`CURRENT_TIMESTAMP`
    ),
    profilePicture: text(),
    provider: text(),
    isPremium: boolean().default(false).notNull(),
    // A push at 80% of a limit and when it runs out. Switched in My money.
    budgetReminders: boolean().default(true).notNull(),
    notificationCategories: jsonb()
      .$type<import("../../notifications/policy").CategoryPreferences>()
      .default({})
      .notNull(),
    notificationInApp: boolean().default(true).notNull(),
    notificationPush: boolean().default(true).notNull(),
    notificationEmail: boolean().default(false).notNull(),
    // True for invited-but-not-registered users (created when someone splits
    // with a person who isn't on the app yet). Claimed on signup.
    isPlaceholder: boolean().default(false).notNull(),
    // When the person last opened their activity feed. Newer entries are unread.
    activitySeenAt: timestamp({ withTimezone: true, mode: "string" }),
    // Set when the person deleted their account. The row stays, without their
    // details, so splits and payments shared with others still add up.
    deletedAt: timestamp({ withTimezone: true, mode: "string" }),
  },
  (table) => [unique("users_email_key").on(table.email)]
)

export const expenses = pgTable(
  "expenses",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    userId: uuid(),
    amount: numeric({ precision: 10, scale: 2 }).notNull(),
    categoryId: integer(),
    description: text(),
    expenseDate: timestamp({ withTimezone: true, mode: "string" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    createdAt: timestamp({ withTimezone: true, mode: "string" }).default(
      sql`CURRENT_TIMESTAMP`
    ),
    updatedAt: timestamp({ withTimezone: true, mode: "string" }).default(
      sql`CURRENT_TIMESTAMP`
    ),
    paymentMethodId: integer(),
  },
  (table) => [
    foreignKey({
      columns: [table.categoryId],
      foreignColumns: [category.id],
      name: "expenses_categoryId_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "expenses_userId_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.categoryId],
      foreignColumns: [category.id],
      name: "fk_category",
    }).onDelete("cascade"),
    index("expenses_user_date_idx").on(table.userId, table.expenseDate),
  ]
)

/** Categories people picked by hand, so the same note gets the same one again. */
export const categoryChoices = pgTable(
  "categoryChoices",
  {
    userId: uuid("user_id").notNull(),
    // Lower case, without digits and punctuation. See noteKey.
    note: varchar({ length: 200 }).notNull(),
    categoryId: integer("category_id").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.note] }),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "categoryChoices_user_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.categoryId],
      foreignColumns: [category.id],
      name: "categoryChoices_category_id_fkey",
    }).onDelete("cascade"),
  ]
)

/** What someone plans to spend on a category, every month until changed. */
export const categoryLimits = pgTable(
  "categoryLimits",
  {
    userId: uuid("user_id").notNull(),
    categoryId: integer("category_id").notNull(),
    amount: numeric({ precision: 12, scale: 2 }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.categoryId] }),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "categoryLimits_user_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.categoryId],
      foreignColumns: [category.id],
      name: "categoryLimits_category_id_fkey",
    }).onDelete("cascade"),
  ]
)

/** How far each limit got in a month, so nobody is reminded twice. */
export const budgetReminders = pgTable(
  "budgetReminders",
  {
    userId: uuid("user_id").notNull(),
    // 0 is the overall budget.
    categoryId: integer("category_id").notNull(),
    month: varchar({ length: 7 }).notNull(), // "2026-12"
    level: smallint().notNull(), // 0, 80 or 100
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.categoryId, table.month] }),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "budgetReminders_user_id_fkey",
    }).onDelete("cascade"),
  ]
)

export const paymentMethod = pgTable("paymentMethod", {
  id: serial().primaryKey().notNull(),
  name: varchar({ length: 100 }).notNull(),
})

export const userFinancialSummary = pgTable(
  "userFinancialSummary",
  {
    id: uuid()
      .default(sql`uuid_generate_v4()`)
      .primaryKey()
      .notNull(),
    userId: uuid().notNull(),
    totalIncome: numeric({ precision: 12, scale: 2 }).default("0").notNull(),
    budget: numeric({ precision: 12, scale: 2 }),
    // Legacy: spending is added up from expenses. Not read or written any more.
    amountSpent: numeric({ precision: 12, scale: 2 }).default("0"),
    amountSaved: numeric({ precision: 12, scale: 2 }).default("0"),
    createdAt: timestamp({ withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp({ withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
    month: smallint().notNull(),
    year: smallint().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "userFinancialSummary_userId_fkey",
    }).onDelete("cascade"),
    unique("user_month_year_unique").on(table.userId, table.month, table.year),
    unique("unique_user_month").on(table.userId, table.month, table.year),
    check(
      "userFinancialSummary_month_check",
      sql`(month >= 1) AND (month <= 12)`
    ),
    check("userFinancialSummary_year_check", sql`year >= 2000`),
  ]
)

export const messages = pgTable(
  "messages",
  {
    id: serial().primaryKey().notNull(),
    senderId: uuid("sender_id"),
    receiverId: uuid("receiver_id"),
    message: text().notNull(),
    nonce: text().notNull(),
    voiceKey: text("voice_key"),
    replyToId: integer("reply_to_id"),
    sentAt: timestamp("sent_at", { mode: "string" }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.receiverId],
      foreignColumns: [users.id],
      name: "messages_receiver_id_fkey",
    }),
    foreignKey({
      columns: [table.senderId],
      foreignColumns: [users.id],
      name: "messages_sender_id_fkey",
    }),
    foreignKey({
      columns: [table.replyToId],
      foreignColumns: [table.id],
      name: "messages_reply_to_id_fkey",
    }),
  ]
)

export const directChatPins = pgTable(
  "direct_chat_pins",
  {
    firstUserId: uuid("first_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    secondUserId: uuid("second_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    messageId: integer("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    pinnedBy: uuid("pinned_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    pinnedAt: timestamp("pinned_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.firstUserId, table.secondUserId] })]
)

export const friends = pgTable(
  "friends",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    userId: uuid("user_id").notNull(),
    friendId: uuid("friend_id").notNull(),
    status: varchar({ length: 20 }).default("pending").notNull(), // pending, accepted, rejected
    createdAt: timestamp("created_at", { mode: "string" }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.friendId],
      foreignColumns: [users.id],
      name: "friends_friend_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "friends_user_id_fkey",
    }).onDelete("cascade"),
    unique("friends_user_id_friend_id_key").on(table.userId, table.friendId),
  ]
)

// Pairs whose settled relationship was ended. Keep the marker until they
// establish a new accepted friendship, including after an unblock.
export const friendshipEnds = pgTable(
  "friendshipEnds",
  {
    firstId: uuid("first_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    secondId: uuid("second_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endedAt: timestamp("ended_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.firstId, table.secondId] }),
    check(
      "friendshipEnds_order_check",
      sql`${table.firstId} < ${table.secondId}`
    ),
    index("friendshipEnds_second_idx").on(table.secondId),
  ]
)

// Blocking is directional. Each person can remove only their own block.
export const userBlocks = pgTable(
  "userBlocks",
  {
    blockerId: uuid("blocker_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    blockedId: uuid("blocked_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.blockerId, table.blockedId] }),
    check(
      "userBlocks_distinct_check",
      sql`${table.blockerId} <> ${table.blockedId}`
    ),
    index("userBlocks_blocked_idx").on(table.blockedId),
  ]
)

// Records written on behalf of an unregistered contact. Keep the decision
// independent of the friendship so declining or cancelling cannot expose debt.
export const provisionalEntries = pgTable(
  "provisionalEntries",
  {
    kind: text().$type<"expense" | "payment">().notNull(),
    entryId: uuid("entry_id").notNull(),
    inviteeId: uuid("invitee_id").notNull(),
    inviterId: uuid("inviter_id").notNull(),
    status: text()
      .$type<"pending" | "accepted" | "declined">()
      .default("pending")
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.kind, table.entryId, table.inviteeId] }),
    index("provisionalEntries_invitation_idx").on(
      table.inviteeId,
      table.inviterId,
      table.status
    ),
    check(
      "provisionalEntries_kind_check",
      sql`${table.kind} IN ('expense','payment')`
    ),
    check(
      "provisionalEntries_status_check",
      sql`${table.status} IN ('pending','accepted','declined')`
    ),
  ]
)

// ======================================
// Group Tables
// ======================================

export const groups = pgTable(
  "groups",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    name: varchar({ length: 255 }).notNull(),
    description: text(),
    image: text(),
    type: varchar("type", { length: 20 }).default("general").notNull(),
    createdByUser: uuid("createdByUser").notNull(),
    simplifyDebts: boolean("simplify_debts").default(true).notNull(),
    createdAt: timestamp("created_at", {
      withTimezone: true,
      mode: "string",
    }).defaultNow(),
    updatedAt: timestamp("updated_at", {
      withTimezone: true,
      mode: "string",
    }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.createdByUser],
      foreignColumns: [users.id],
      name: "groups_createdByUser_fkey",
    }).onDelete("cascade"),
  ]
)

export const groupMembers = pgTable(
  "groupMembers",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    groupId: uuid("groupId").notNull(),
    userId: uuid("userId").notNull(),
    createdAt: timestamp("created_at", { mode: "string" }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.groupId],
      foreignColumns: [groups.id],
      name: "groupMembers_groupId_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "groupMembers_userId_fkey",
    }).onDelete("cascade"),
    unique("groupMembers_groupId_userId_key").on(table.groupId, table.userId),
    index("groupMembers_user_idx").on(table.userId),
  ]
)

// groupMembers is strictly the active roster. Keep each absence, even after
// rejoining, so private activity during that interval stays private.
export const groupDepartures = pgTable(
  "groupDepartures",
  {
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    leftAt: timestamp("left_at", { withTimezone: true, mode: "string" })
      .default(sql`clock_timestamp()`)
      .notNull(),
    rejoinedAt: timestamp("rejoined_at", {
      withTimezone: true,
      mode: "string",
    }),
    deletedAt: timestamp("deleted_at", { withTimezone: true, mode: "string" }),
    group: jsonb("group_info").$type<typeof groups.$inferSelect>().notNull(),
    memberIds: uuid("member_ids").array().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.groupId, table.leftAt] }),
    index("groupDepartures_group_idx").on(table.groupId),
  ]
)

export const userPassphrases = pgTable(
  "userPassphrases",
  {
    userId: uuid().primaryKey().notNull(),
    cipherText: text().notNull(),
    iv: text().notNull(),
    createdAt: timestamp({ mode: "string" }).defaultNow(),
    updatedAt: timestamp({ mode: "string" }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "userPassphrases_userId_fkey",
    }),
  ]
)

export const userKeys = pgTable(
  "userKeys",
  {
    userId: uuid().primaryKey().notNull(),
    publicKey: text().notNull(),
    encryptedPrivateKey: text().notNull(),
    recoveryBackup: jsonb("recovery_backup"),
    pinAttempts: integer("pin_attempts").default(0).notNull(),
    pinWindowStart: timestamp("pin_window_start", {
      mode: "string",
      withTimezone: true,
    }),
    createdAt: timestamp({ mode: "string" }).defaultNow(),
    updatedAt: timestamp({ mode: "string" }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "userKeys_userId_fkey",
    }),
  ]
)

// ======================================
// Split Expense Tables
// ======================================

export const splitExpenses = pgTable(
  "splitExpenses",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    createdBy: uuid("created_by").notNull(),
    paidBy: uuid("paid_by").notNull(),
    description: text().notNull(),
    totalAmount: numeric("total_amount", { precision: 12, scale: 2 }).notNull(),
    category: integer(),
    groupId: uuid("group_id"),
    splitType: varchar("split_type", { length: 20 }).default("equal").notNull(),
    receiptKey: text("receipt_key"),
    receiptType: text("receipt_type"),
    expenseDate: timestamp("expense_date", {
      withTimezone: true,
      mode: "string",
    })
      .defaultNow()
      .notNull(),
    // Legacy: payments no longer belong to one expense. Not read any more.
    status: varchar({ length: 20 }).default("pending").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.createdBy],
      foreignColumns: [users.id],
      name: "splitExpenses_created_by_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.paidBy],
      foreignColumns: [users.id],
      name: "splitExpenses_paid_by_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.category],
      foreignColumns: [category.id],
      name: "splitExpenses_category_fkey",
    }).onDelete("set null"),
    foreignKey({
      columns: [table.groupId],
      foreignColumns: [groups.id],
      name: "splitExpenses_group_id_fkey",
    }).onDelete("cascade"),
    index("splitExpenses_group_idx").on(table.groupId, table.expenseDate),
    index("splitExpenses_paid_by_idx").on(table.paidBy),
  ]
)

export interface ExpenseSnapshot {
  description: string
  totalAmount: number
  paidBy: string
  createdBy: string
  createdAt: string
  categoryId: number | null
  expenseDate: string
  splitType: string
  participants: { userId: string; amountOwed: number; value: number | null }[]
}

// No FK to the live split: deletion is itself a retained version. Store user
// IDs only, so account deletion still anonymises the names shown in history.
export const expenseHistory = pgTable(
  "expenseHistory",
  {
    id: uuid().defaultRandom().primaryKey(),
    expenseId: uuid("expense_id").notNull(),
    groupId: uuid("group_id"),
    performedBy: uuid("performed_by"),
    action: text({
      enum: ["baseline", "created", "updated", "deleted"],
    }).notNull(),
    version: integer().notNull(),
    snapshot: jsonb().$type<ExpenseSnapshot>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .default(sql`clock_timestamp()`)
      .notNull(),
  },
  (table) => [
    unique("expenseHistory_version_key").on(table.expenseId, table.version),
    check(
      "expenseHistory_action_check",
      sql`${table.action} IN ('baseline','created','updated','deleted')`
    ),
  ]
)

export const splitExpenseParticipants = pgTable(
  "splitExpenseParticipants",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    splitExpenseId: uuid("split_expense_id").notNull(),
    userId: uuid("user_id").notNull(),
    amountOwed: numeric("amount_owed", { precision: 12, scale: 2 }).notNull(),
    // What was typed for this person: a percent, a share count, an extra amount.
    splitValue: numeric("split_value", { precision: 12, scale: 2 }),
    // Legacy: see settlements. amountPaid, status and settledAt are not read any more.
    amountPaid: numeric("amount_paid", { precision: 12, scale: 2 })
      .default("0")
      .notNull(),
    isPayer: boolean("is_payer").default(false).notNull(),
    status: varchar({ length: 20 }).default("pending").notNull(),
    settledAt: timestamp("settled_at", { withTimezone: true, mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.splitExpenseId],
      foreignColumns: [splitExpenses.id],
      name: "splitExpenseParticipants_split_expense_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "splitExpenseParticipants_user_id_fkey",
    }).onDelete("cascade"),
    index("splitExpenseParticipants_expense_idx").on(table.splitExpenseId),
    index("splitExpenseParticipants_user_idx").on(table.userId),
  ]
)

/**
 * Money one person paid another. A payment counts towards a group's balance, or
 * towards the two people's own balance when groupId is empty.
 */
export const settlements = pgTable(
  "settlements",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    // One settle-up can cover several groups. Its payments share a batch.
    batchId: uuid("batch_id").defaultRandom().notNull(),
    groupId: uuid("group_id"),
    createdBy: uuid("created_by"),
    // Legacy: older payments were tied to one expense.
    splitExpenseId: uuid("split_expense_id"),
    payerId: uuid("payer_id").notNull(),
    payeeId: uuid("payee_id").notNull(),
    amount: numeric({ precision: 12, scale: 2 }).notNull(),
    note: text(),
    settledAt: timestamp("settled_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.splitExpenseId],
      foreignColumns: [splitExpenses.id],
      name: "settlements_split_expense_id_fkey",
    }).onDelete("set null"),
    foreignKey({
      columns: [table.groupId],
      foreignColumns: [groups.id],
      name: "settlements_group_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.createdBy],
      foreignColumns: [users.id],
      name: "settlements_created_by_fkey",
    }).onDelete("set null"),
    foreignKey({
      columns: [table.payerId],
      foreignColumns: [users.id],
      name: "settlements_payer_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.payeeId],
      foreignColumns: [users.id],
      name: "settlements_payee_id_fkey",
    }).onDelete("cascade"),
    index("settlements_batch_idx").on(table.batchId),
    index("settlements_group_idx").on(table.groupId, table.settledAt),
    index("settlements_payer_idx").on(table.payerId),
    index("settlements_payee_idx").on(table.payeeId),
  ]
)

// Legacy: balances are calculated from expenses and payments. Not used any more.
export const userBalances = pgTable(
  "userBalances",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    userId: uuid("user_id").notNull(),
    friendId: uuid("friend_id").notNull(),
    balance: numeric({ precision: 12, scale: 2 }).default("0").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "userBalances_user_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.friendId],
      foreignColumns: [users.id],
      name: "userBalances_friend_id_fkey",
    }).onDelete("cascade"),
    unique("userBalances_user_friend_unique").on(table.userId, table.friendId),
  ]
)

// ======================================
// OTP Transactions Table
// ======================================

export const otpTransactions = pgTable("otpTransactions", {
  id: uuid().defaultRandom().primaryKey().notNull(),
  email: varchar({ length: 150 }).notNull(),
  otp: varchar({ length: 10 }).notNull(),
  context: varchar({ length: 50 }).notNull(), // 'signup', 'forgot_password', etc
  isUsed: boolean().default(false).notNull(),
  expiresAt: timestamp({ withTimezone: true, mode: "string" }).notNull(),
  createdAt: timestamp({ withTimezone: true, mode: "string" })
    .defaultNow()
    .notNull(),
})

export const deviceTokens = pgTable(
  "deviceTokens",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    userId: uuid().notNull(),
    token: text().notNull(),
    platform: varchar({ length: 20 }).notNull(), // ios, android
    createdAt: timestamp({ withTimezone: true, mode: "string" }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "deviceTokens_userId_fkey",
    }).onDelete("cascade"),
    unique("deviceTokens_userId_token_key").on(table.userId, table.token),
  ]
)

export const notifications = pgTable(
  "notifications",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    userId: uuid().notNull(),
    title: text().notNull(),
    body: text().notNull(),
    data: text(), // JSON string
    type: varchar({ length: 50 }),
    isRead: boolean().default(false).notNull(),
    createdAt: timestamp({ withTimezone: true, mode: "string" }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "notifications_userId_fkey",
    }).onDelete("cascade"),
    index("notifications_user_idx").on(table.userId, table.createdAt),
  ]
)

// ======================================
// Group Messages Table (Premium-gated chat)
// ======================================

export const groupMessages = pgTable(
  "groupMessages",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    groupId: uuid("group_id").notNull(),
    senderId: uuid("sender_id").notNull(),
    message: text().notNull(),
    messageType: varchar("message_type", { length: 20 })
      .default("text")
      .notNull(), // text, expense_added, settlement, member_joined, member_left
    metadata: text(), // JSON string: { expenseId, amount, etc. }
    sentAt: timestamp("sent_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.groupId],
      foreignColumns: [groups.id],
      name: "groupMessages_group_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.senderId],
      foreignColumns: [users.id],
      name: "groupMessages_sender_id_fkey",
    }).onDelete("cascade"),
  ]
)

// ======================================
// Group Balances Table (legacy: never written, not used any more)
// ======================================

export const groupBalances = pgTable(
  "groupBalances",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    groupId: uuid("group_id").notNull(),
    userId: uuid("user_id").notNull(),
    friendId: uuid("friend_id").notNull(),
    balance: numeric({ precision: 12, scale: 2 }).default("0").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.groupId],
      foreignColumns: [groups.id],
      name: "groupBalances_group_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "groupBalances_user_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.friendId],
      foreignColumns: [users.id],
      name: "groupBalances_friend_id_fkey",
    }).onDelete("cascade"),
    unique("groupBalances_group_user_friend_unique").on(
      table.groupId,
      table.userId,
      table.friendId
    ),
  ]
)

// ======================================
// Activity Logs Table
// ======================================

export const activityLogs = pgTable(
  "activityLogs",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    userId: uuid("user_id").notNull(), // who performed the action
    targetUserId: uuid("target_user_id"), // affected user (for 1:1 splits)
    groupId: uuid("group_id"), // null for 1:1 activities
    splitExpenseId: uuid("split_expense_id"),
    action: varchar({ length: 30 }).notNull(), // expense_created, expense_updated, expense_deleted, settlement_created, member_added, member_removed
    description: text().notNull(), // human-readable description
    metadata: text(), // JSON string with additional details
    // Everyone a non-group entry concerns. Group entries are for all members.
    audience: uuid()
      .array()
      .default(sql`'{}'::uuid[]`)
      .notNull(),
    // Legacy: one flag can't be shared by several readers. See activitySeenAt.
    isRead: boolean().default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "activityLogs_user_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.targetUserId],
      foreignColumns: [users.id],
      name: "activityLogs_target_user_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.groupId],
      foreignColumns: [groups.id],
      name: "activityLogs_group_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.splitExpenseId],
      foreignColumns: [splitExpenses.id],
      name: "activityLogs_split_expense_id_fkey",
    }).onDelete("set null"),
    index("activityLogs_group_idx").on(table.groupId, table.createdAt),
    index("activityLogs_audience_idx").using("gin", table.audience),
  ]
)

// ======================================
// Refresh Tokens Table (rotating refresh tokens for auth)
// ======================================

export const refreshTokens = pgTable(
  "refreshTokens",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    userId: uuid("userId").notNull(),
    tokenHash: varchar({ length: 64 }).notNull(), // sha256 hex of the refresh token
    expiresAt: timestamp({ withTimezone: true, mode: "string" }).notNull(),
    createdAt: timestamp({ withTimezone: true, mode: "string" }).defaultNow(),
    revokedAt: timestamp({ withTimezone: true, mode: "string" }),
  },
  (table) => [
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "refreshTokens_userId_fkey",
    }).onDelete("cascade"),
    unique("refreshTokens_tokenHash_key").on(table.tokenHash),
  ]
)
export const notificationDeliveries = pgTable(
  "notificationDeliveries",
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    eventId: uuid().notNull(),
    event: text().notNull(),
    channel: text().notNull(),
    deviceId: uuid(),
    payload: jsonb().$type<{
      title: string
      body: string
      data: Record<string, string>
    }>(),
    status: text().notNull(),
    reason: text(),
    attempts: integer().default(0).notNull(),
    availableAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("delivery_due_idx").on(table.status, table.availableAt),
    index("delivery_owner_idx").on(table.userId, table.createdAt),
  ]
)

export const reminderCooldowns = pgTable(
  "reminderCooldowns",
  {
    senderId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    recipientId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sentAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.senderId, table.recipientId] })]
)
export const notificationPolicyOverrides = pgTable(
  "notificationPolicyOverrides",
  {
    event: text().notNull(),
    channel: text().notNull(),
    enabled: boolean().notNull(),
  },
  (table) => [primaryKey({ columns: [table.event, table.channel] })]
)
