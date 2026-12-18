CREATE TABLE "budgetReminders" (
	"user_id" uuid NOT NULL,
	"category_id" integer NOT NULL,
	"month" varchar(7) NOT NULL,
	"level" smallint NOT NULL,
	CONSTRAINT "budgetReminders_user_id_category_id_month_pk" PRIMARY KEY("user_id","category_id","month")
);
--> statement-breakpoint
CREATE TABLE "categoryLimits" (
	"user_id" uuid NOT NULL,
	"category_id" integer NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "categoryLimits_user_id_category_id_pk" PRIMARY KEY("user_id","category_id")
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "budgetReminders" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "budgetReminders" ADD CONSTRAINT "budgetReminders_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categoryLimits" ADD CONSTRAINT "categoryLimits_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categoryLimits" ADD CONSTRAINT "categoryLimits_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "public"."category"("id") ON DELETE cascade ON UPDATE no action;