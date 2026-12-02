ALTER TABLE "activityLogs" DROP CONSTRAINT "activityLogs_split_expense_id_fkey";
--> statement-breakpoint
ALTER TABLE "settlements" DROP CONSTRAINT "settlements_split_expense_id_fkey";
--> statement-breakpoint
ALTER TABLE "settlements" ALTER COLUMN "split_expense_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "activityLogs" ADD COLUMN "audience" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN "simplify_debts" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "batch_id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "group_id" uuid;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "created_by" uuid;--> statement-breakpoint
ALTER TABLE "splitExpenseParticipants" ADD COLUMN "split_value" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "activitySeenAt" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "activityLogs" ADD CONSTRAINT "activityLogs_split_expense_id_fkey" FOREIGN KEY ("split_expense_id") REFERENCES "public"."splitExpenses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_split_expense_id_fkey" FOREIGN KEY ("split_expense_id") REFERENCES "public"."splitExpenses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activityLogs_group_idx" ON "activityLogs" USING btree ("group_id","created_at");--> statement-breakpoint
CREATE INDEX "activityLogs_audience_idx" ON "activityLogs" USING gin ("audience");--> statement-breakpoint
CREATE INDEX "expenses_user_date_idx" ON "expenses" USING btree ("userId","expenseDate");--> statement-breakpoint
CREATE INDEX "groupMembers_user_idx" ON "groupMembers" USING btree ("userId");--> statement-breakpoint
CREATE INDEX "notifications_user_idx" ON "notifications" USING btree ("userId","createdAt");--> statement-breakpoint
CREATE INDEX "settlements_batch_idx" ON "settlements" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "settlements_group_idx" ON "settlements" USING btree ("group_id","settled_at");--> statement-breakpoint
CREATE INDEX "settlements_payer_idx" ON "settlements" USING btree ("payer_id");--> statement-breakpoint
CREATE INDEX "settlements_payee_idx" ON "settlements" USING btree ("payee_id");--> statement-breakpoint
CREATE INDEX "splitExpenseParticipants_expense_idx" ON "splitExpenseParticipants" USING btree ("split_expense_id");--> statement-breakpoint
CREATE INDEX "splitExpenseParticipants_user_idx" ON "splitExpenseParticipants" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "splitExpenses_group_idx" ON "splitExpenses" USING btree ("group_id","expense_date");--> statement-breakpoint
CREATE INDEX "splitExpenses_paid_by_idx" ON "splitExpenses" USING btree ("paid_by");--> statement-breakpoint
-- Older payments were tied to one expense. Give them that expense's group.
UPDATE "settlements" s SET "group_id" = e."group_id" FROM "splitExpenses" e WHERE e."id" = s."split_expense_id";--> statement-breakpoint
UPDATE "settlements" SET "created_by" = "payer_id" WHERE "created_by" IS NULL;--> statement-breakpoint
-- Anything marked as paid without a payment behind it becomes one, so that
-- "shares minus payments" matches the balances people saw before.
INSERT INTO "settlements" ("group_id", "created_by", "split_expense_id", "payer_id", "payee_id", "amount", "note", "settled_at")
SELECT e."group_id", p."user_id", e."id", p."user_id", e."paid_by", p."amount_paid" - paid."total", 'Earlier payment', COALESCE(p."settled_at", e."updated_at")
FROM "splitExpenseParticipants" p
JOIN "splitExpenses" e ON e."id" = p."split_expense_id"
CROSS JOIN LATERAL (
  SELECT COALESCE(SUM(s."amount"), 0) AS "total" FROM "settlements" s
  WHERE s."split_expense_id" = e."id" AND s."payer_id" = p."user_id"
) paid
WHERE p."user_id" <> e."paid_by" AND p."amount_paid" > paid."total";--> statement-breakpoint
UPDATE "activityLogs" a SET "audience" = ARRAY(
  SELECT DISTINCT p."user_id" FROM "splitExpenseParticipants" p WHERE p."split_expense_id" = a."split_expense_id"
) WHERE a."group_id" IS NULL AND a."split_expense_id" IS NOT NULL;--> statement-breakpoint
UPDATE "users" SET "activitySeenAt" = now();--> statement-breakpoint
-- The app refers to these by number, so only fill in empty tables.
INSERT INTO "category" ("id", "name")
SELECT * FROM (VALUES (1, 'Food & Dining'), (2, 'Transportation'), (3, 'Shopping'), (4, 'Bills & Utilities'), (5, 'Entertainment'), (6, 'Others')) AS seed("id", "name")
WHERE NOT EXISTS (SELECT 1 FROM "category");--> statement-breakpoint
INSERT INTO "paymentMethod" ("id", "name")
SELECT * FROM (VALUES (1, 'Cash'), (2, 'Credit Card'), (3, 'Debit Card')) AS seed("id", "name")
WHERE NOT EXISTS (SELECT 1 FROM "paymentMethod");--> statement-breakpoint
SELECT setval(pg_get_serial_sequence('"category"', 'id'), (SELECT MAX("id") FROM "category"));--> statement-breakpoint
SELECT setval(pg_get_serial_sequence('"paymentMethod"', 'id'), (SELECT MAX("id") FROM "paymentMethod"));
