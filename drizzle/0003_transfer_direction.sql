CREATE TYPE "public"."transfer_direction" AS ENUM('out', 'in');--> statement-breakpoint
ALTER TABLE "transactions" DROP CONSTRAINT "transactions_transfer_consistency";--> statement-breakpoint
DROP INDEX "transactions_transfer_group_idx";--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "transfer_direction" "transfer_direction";--> statement-breakpoint
CREATE UNIQUE INDEX "transactions_transfer_group_direction_uq" ON "transactions" USING btree ("transfer_group_id","transfer_direction");--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_transfer_consistency" CHECK (("transactions"."type" = 'transfer' and "transactions"."transfer_group_id" is not null and "transactions"."category_id" is null and "transactions"."transfer_direction" is not null) or ("transactions"."type" <> 'transfer' and "transactions"."transfer_group_id" is null and "transactions"."transfer_direction" is null));