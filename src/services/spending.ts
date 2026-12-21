import { sql } from "drizzle-orm"
import { visibleDirectEntry } from "./directInvitations"

/**
 * Everything a person spent: their own expenses and their share of splits.
 * Lists, totals and limits all read from here so they always agree.
 */
export const spending = (userId: string) => sql`(
  SELECT 'personal' AS kind, id, amount, description, "categoryId", "paymentMethodId",
         "expenseDate", "createdAt", NULL::uuid AS "groupId"
  FROM expenses WHERE "userId" = ${userId}
  UNION ALL
  SELECT 'split', e.id, p.amount_owed, e.description, e.category, NULL,
         e.expense_date, e.created_at, e.group_id
  FROM "splitExpenseParticipants" p JOIN "splitExpenses" e ON e.id = p.split_expense_id
  WHERE p.user_id = ${userId} AND p.amount_owed > 0 AND ${visibleDirectEntry(userId, "expense", sql`e.id`)}
)`
