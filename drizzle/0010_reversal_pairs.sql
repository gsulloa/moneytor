CREATE TABLE "reversal_dismissals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"expense_id" uuid NOT NULL,
	"income_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "reversal_group_id" uuid;--> statement-breakpoint
ALTER TABLE "reversal_dismissals" ADD CONSTRAINT "reversal_dismissals_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "neon_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reversal_dismissals" ADD CONSTRAINT "reversal_dismissals_expense_id_transactions_id_fk" FOREIGN KEY ("expense_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reversal_dismissals" ADD CONSTRAINT "reversal_dismissals_income_id_transactions_id_fk" FOREIGN KEY ("income_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "reversal_dismissals_user_pair_uq" ON "reversal_dismissals" USING btree ("user_id","expense_id","income_id");--> statement-breakpoint
CREATE UNIQUE INDEX "transactions_reversal_expense_uq" ON "transactions" USING btree ("reversal_group_id") WHERE "transactions"."reversal_group_id" is not null and "transactions"."type" = 'expense';--> statement-breakpoint
CREATE INDEX "transactions_reversal_group_idx" ON "transactions" USING btree ("reversal_group_id") WHERE "transactions"."reversal_group_id" is not null;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_reversal_type_check" CHECK ("transactions"."reversal_group_id" is null or "transactions"."type" in ('income', 'expense'));