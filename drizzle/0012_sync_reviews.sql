CREATE TABLE "sync_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"external_id" text NOT NULL,
	"occurred_at" date NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"description" text NOT NULL,
	"entry_type" text NOT NULL,
	"direction" text NOT NULL,
	"reason_code" text NOT NULL,
	"reason_text" text NOT NULL,
	"candidate_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolution" text,
	"resolution_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sync_reviews_amount_minor_positive" CHECK ("sync_reviews"."amount_minor" > 0),
	CONSTRAINT "sync_reviews_currency_iso4217" CHECK ("sync_reviews"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "sync_reviews_entry_direction_check" CHECK (("sync_reviews"."entry_type" = 'expense' and "sync_reviews"."direction" = 'out') or ("sync_reviews"."entry_type" = 'income' and "sync_reviews"."direction" = 'in')),
	CONSTRAINT "sync_reviews_reason_code_format" CHECK ("sync_reviews"."reason_code" ~ '^[a-z_]{1,40}$'),
	CONSTRAINT "sync_reviews_text_length" CHECK (char_length("sync_reviews"."description") <= 500 and char_length("sync_reviews"."reason_text") <= 500),
	CONSTRAINT "sync_reviews_candidates_check" CHECK (case when jsonb_typeof("sync_reviews"."candidate_ids") = 'array' then jsonb_array_length("sync_reviews"."candidate_ids") <= 10 else false end),
	CONSTRAINT "sync_reviews_resolution_check" CHECK (("sync_reviews"."resolved_at" is null and "sync_reviews"."resolution" is null) or ("sync_reviews"."resolved_at" is not null and "sync_reviews"."resolution" in ('created', 'linked', 'converted', 'dismissed'))),
	CONSTRAINT "sync_reviews_resolution_note_length" CHECK ("sync_reviews"."resolution_note" is null or char_length("sync_reviews"."resolution_note") <= 200)
);
--> statement-breakpoint
ALTER TABLE "sync_reviews" ADD CONSTRAINT "sync_reviews_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "neon_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_reviews" ADD CONSTRAINT "sync_reviews_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sync_reviews_user_account_external_id_uq" ON "sync_reviews" USING btree ("user_id","account_id","external_id");--> statement-breakpoint
CREATE INDEX "sync_reviews_user_open_idx" ON "sync_reviews" USING btree ("user_id","occurred_at") WHERE "sync_reviews"."resolved_at" is null;