CREATE TABLE "duplicate_dismissals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"group_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "duplicate_dismissals_key_format" CHECK ("duplicate_dismissals"."group_key" ~ '^[0-9a-f]{40}$')
);
--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "duplicate_of" uuid;--> statement-breakpoint
ALTER TABLE "duplicate_dismissals" ADD CONSTRAINT "duplicate_dismissals_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "neon_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "duplicate_dismissals_user_key_uq" ON "duplicate_dismissals" USING btree ("user_id","group_key");--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_duplicate_check" CHECK ("transactions"."duplicate_of" is null or ("transactions"."type" in ('income', 'expense') and "transactions"."reversal_group_id" is null and "transactions"."duplicate_of" <> "transactions"."id"));