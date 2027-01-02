ALTER TABLE "users" ADD COLUMN "notificationInApp" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "notificationPush" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "notificationEmail" boolean DEFAULT false NOT NULL;