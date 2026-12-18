CREATE TABLE "categoryChoices" (
	"user_id" uuid NOT NULL,
	"note" varchar(200) NOT NULL,
	"category_id" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "categoryChoices_user_id_note_pk" PRIMARY KEY("user_id","note")
);
--> statement-breakpoint
ALTER TABLE "categoryChoices" ADD CONSTRAINT "categoryChoices_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categoryChoices" ADD CONSTRAINT "categoryChoices_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "public"."category"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
INSERT INTO "category" ("name")
SELECT seed."name" FROM (VALUES ('Groceries'), ('Travel'), ('Rent'), ('Health')) AS seed("name")
WHERE NOT EXISTS (SELECT 1 FROM "category" c WHERE LOWER(c."name") = LOWER(seed."name"));
