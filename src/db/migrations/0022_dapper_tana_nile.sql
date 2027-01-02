CREATE TABLE "notificationDeliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" uuid NOT NULL,
	"eventId" uuid NOT NULL,
	"event" text NOT NULL,
	"channel" text NOT NULL,
	"deviceId" uuid,
	"payload" jsonb,
	"status" text NOT NULL,
	"reason" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"availableAt" timestamp with time zone DEFAULT now() NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reminderCooldowns" (
	"senderId" uuid NOT NULL,
	"recipientId" uuid NOT NULL,
	"sentAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reminderCooldowns_senderId_recipientId_pk" PRIMARY KEY("senderId","recipientId")
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "notificationCategories" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "notificationDeliveries" ADD CONSTRAINT "notificationDeliveries_userId_users_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminderCooldowns" ADD CONSTRAINT "reminderCooldowns_senderId_users_id_fk" FOREIGN KEY ("senderId") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminderCooldowns" ADD CONSTRAINT "reminderCooldowns_recipientId_users_id_fk" FOREIGN KEY ("recipientId") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "delivery_due_idx" ON "notificationDeliveries" USING btree ("status","availableAt");--> statement-breakpoint
CREATE INDEX "delivery_owner_idx" ON "notificationDeliveries" USING btree ("userId","createdAt");