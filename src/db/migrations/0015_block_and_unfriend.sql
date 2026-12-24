CREATE TABLE "friendshipEnds" (
	"first_id" uuid NOT NULL,
	"second_id" uuid NOT NULL,
	"ended_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "friendshipEnds_first_id_second_id_pk" PRIMARY KEY("first_id","second_id"),
	CONSTRAINT "friendshipEnds_order_check" CHECK ("friendshipEnds"."first_id" < "friendshipEnds"."second_id")
);
--> statement-breakpoint
CREATE TABLE "userBlocks" (
	"blocker_id" uuid NOT NULL,
	"blocked_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "userBlocks_blocker_id_blocked_id_pk" PRIMARY KEY("blocker_id","blocked_id"),
	CONSTRAINT "userBlocks_distinct_check" CHECK ("userBlocks"."blocker_id" <> "userBlocks"."blocked_id")
);
--> statement-breakpoint
ALTER TABLE "friendshipEnds" ADD CONSTRAINT "friendshipEnds_first_id_users_id_fk" FOREIGN KEY ("first_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "friendshipEnds" ADD CONSTRAINT "friendshipEnds_second_id_users_id_fk" FOREIGN KEY ("second_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "userBlocks" ADD CONSTRAINT "userBlocks_blocker_id_users_id_fk" FOREIGN KEY ("blocker_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "userBlocks" ADD CONSTRAINT "userBlocks_blocked_id_users_id_fk" FOREIGN KEY ("blocked_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "friendshipEnds_second_idx" ON "friendshipEnds" USING btree ("second_id");--> statement-breakpoint
CREATE INDEX "userBlocks_blocked_idx" ON "userBlocks" USING btree ("blocked_id");