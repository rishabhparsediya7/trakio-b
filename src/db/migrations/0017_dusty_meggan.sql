ALTER TABLE "userKeys" ADD COLUMN "pin_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "userKeys" ADD COLUMN "pin_window_start" timestamp with time zone;