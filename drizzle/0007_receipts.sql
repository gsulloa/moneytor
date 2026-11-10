CREATE TYPE "public"."receipt_payment_method" AS ENUM('card', 'cash', 'other');--> statement-breakpoint
CREATE TABLE "receipt_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"description" text NOT NULL,
	"product_key" text NOT NULL,
	"quantity" integer NOT NULL,
	"weight_g" integer,
	"unit_price_minor" bigint,
	"total_minor" bigint NOT NULL,
	"vat_rate_bp" integer,
	CONSTRAINT "receipt_items_line_no_positive" CHECK ("receipt_items"."line_no" > 0),
	CONSTRAINT "receipt_items_quantity_positive" CHECK ("receipt_items"."quantity" > 0),
	CONSTRAINT "receipt_items_weight_g_positive" CHECK ("receipt_items"."weight_g" is null or "receipt_items"."weight_g" > 0),
	CONSTRAINT "receipt_items_total_minor_positive" CHECK ("receipt_items"."total_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"merchant" text NOT NULL,
	"external_id" text NOT NULL,
	"store_code" text NOT NULL,
	"purchased_on" date NOT NULL,
	"purchased_time" time,
	"total_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"payment_method" "receipt_payment_method" NOT NULL,
	"transaction_id" uuid,
	"import_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receipts_total_minor_positive" CHECK ("receipts"."total_minor" > 0),
	CONSTRAINT "receipts_currency_iso4217" CHECK ("receipts"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "receipts_merchant_format" CHECK ("receipts"."merchant" ~ '^[a-z0-9-]{2,30}$')
);
--> statement-breakpoint
ALTER TABLE "receipt_items" ADD CONSTRAINT "receipt_items_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "neon_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_items" ADD CONSTRAINT "receipt_items_receipt_id_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."receipts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "neon_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_import_id_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."imports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "receipt_items_receipt_line_uq" ON "receipt_items" USING btree ("receipt_id","line_no");--> statement-breakpoint
CREATE INDEX "receipt_items_user_product_key_idx" ON "receipt_items" USING btree ("user_id","product_key");--> statement-breakpoint
CREATE UNIQUE INDEX "receipts_user_merchant_external_id_uq" ON "receipts" USING btree ("user_id","merchant","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "receipts_transaction_id_uq" ON "receipts" USING btree ("transaction_id") WHERE "receipts"."transaction_id" is not null;--> statement-breakpoint
CREATE INDEX "receipts_user_purchased_on_idx" ON "receipts" USING btree ("user_id","purchased_on");--> statement-breakpoint
CREATE INDEX "receipts_import_id_idx" ON "receipts" USING btree ("import_id") WHERE "receipts"."import_id" is not null;