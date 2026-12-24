CREATE TABLE "expenseHistory" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"expense_id" uuid NOT NULL,
	"group_id" uuid,
	"performed_by" uuid,
	"action" text NOT NULL,
	"version" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "expenseHistory_version_key" UNIQUE("expense_id","version"),
	CONSTRAINT "expenseHistory_action_check" CHECK ("expenseHistory"."action" IN ('baseline','created','updated','deleted'))
);
--> statement-breakpoint
-- The current state is known, but the original shares and edit times are not.
INSERT INTO "expenseHistory" (expense_id, group_id, action, version, snapshot)
SELECT e.id, e.group_id, 'baseline', 1, jsonb_build_object(
  'description', e.description, 'totalAmount', e.total_amount,
  'paidBy', e.paid_by, 'createdBy', e.created_by, 'createdAt', e.created_at,
  'categoryId', e.category, 'expenseDate', e.expense_date, 'splitType', e.split_type,
  'participants', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'userId', p.user_id, 'amountOwed', p.amount_owed, 'value', p.split_value
    ) ORDER BY p.user_id)
    FROM "splitExpenseParticipants" p WHERE p.split_expense_id = e.id
  ), '[]'::jsonb)
) FROM "splitExpenses" e;
