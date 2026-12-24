CREATE TABLE "provisionalEntries" (
	"kind" text NOT NULL,
	"entry_id" uuid NOT NULL,
	"invitee_id" uuid NOT NULL,
	"inviter_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	CONSTRAINT "provisionalEntries_kind_entry_id_invitee_id_pk" PRIMARY KEY("kind","entry_id","invitee_id"),
	CONSTRAINT "provisionalEntries_kind_check" CHECK ("provisionalEntries"."kind" IN ('expense','payment')),
	CONSTRAINT "provisionalEntries_status_check" CHECK ("provisionalEntries"."status" IN ('pending','accepted','declined'))
);
--> statement-breakpoint
CREATE INDEX "provisionalEntries_invitation_idx" ON "provisionalEntries" USING btree ("invitee_id","inviter_id","status");

--> statement-breakpoint
-- Existing registered accounts retain their current financial history.
-- Contacts who have not joined must review their own direct entries on signup.
INSERT INTO "provisionalEntries" (kind, entry_id, invitee_id, inviter_id)
SELECT DISTINCT ON (h.expense_id,u.id) 'expense', h.expense_id, u.id, (h.snapshot->>'createdBy')::uuid
FROM "expenseHistory" h
JOIN users u ON u."isPlaceholder" AND (
 h.snapshot->>'paidBy'=u.id::text OR h.snapshot->'participants' @> jsonb_build_array(jsonb_build_object('userId',u.id))
)
WHERE h.group_id IS NULL AND h.snapshot->>'createdBy'<>u.id::text
ORDER BY h.expense_id,u.id,h.version
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "provisionalEntries" (kind, entry_id, invitee_id, inviter_id)
SELECT 'payment',s.batch_id,u.id,CASE WHEN s.payer_id=u.id THEN s.payee_id ELSE s.payer_id END
FROM settlements s JOIN users u ON u."isPlaceholder" AND u.id IN (s.payer_id,s.payee_id)
WHERE s.group_id IS NULL
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO friends (user_id,friend_id,status)
SELECT DISTINCT inviter_id,invitee_id,'pending' FROM "provisionalEntries"
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Old deleted-expense activity predates stable expense IDs. Such rows cannot
-- be connected to an invitation for review, so never grant them upon signup.
UPDATE "activityLogs" a SET audience=ARRAY(
  SELECT person FROM unnest(a.audience) AS person
  WHERE NOT EXISTS(SELECT 1 FROM users u WHERE u.id=person AND u."isPlaceholder")
)
WHERE a.group_id IS NULL AND a.action LIKE 'expense_%'
  AND a.split_expense_id IS NULL AND a.metadata::jsonb->>'expenseId' IS NULL;
