ALTER TABLE "transactions" ADD COLUMN "suggested_category_id" uuid;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "suggestion_confidence" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "suggestion_reason" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "suggestion_flag" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "suggested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_suggested_category_id_categories_id_fk" FOREIGN KEY ("suggested_category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_suggestion_confidence_check" CHECK ("transactions"."suggestion_confidence" is null or "transactions"."suggestion_confidence" in ('high', 'medium', 'low'));--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_suggestion_reason_length" CHECK ("transactions"."suggestion_reason" is null or char_length("transactions"."suggestion_reason") <= 160);--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_suggestion_flag_check" CHECK ("transactions"."suggestion_flag" is null or "transactions"."suggestion_flag" = 'own_transfer');