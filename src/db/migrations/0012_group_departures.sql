CREATE TABLE "groupDepartures" (
	"group_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"left_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"rejoined_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"group_info" jsonb NOT NULL,
	"member_ids" uuid[] NOT NULL,
	CONSTRAINT "groupDepartures_user_id_group_id_left_at_pk" PRIMARY KEY("user_id","group_id","left_at")
);
--> statement-breakpoint
ALTER TABLE "groupDepartures" ADD CONSTRAINT "groupDepartures_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "groupDepartures" ADD CONSTRAINT "groupDepartures_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "groupDepartures_group_idx" ON "groupDepartures" USING btree ("group_id");