DROP INDEX "registration"."payments_status_idx";--> statement-breakpoint
-- Existing rows: their audit columns were written from the platform clock until now, so they are the best business times we have.
ALTER TABLE "registration"."payments" ADD COLUMN "opened_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "registration"."payments" ADD COLUMN "status_changed_at" timestamp with time zone;--> statement-breakpoint
UPDATE "registration"."payments" SET "opened_at" = "created_at", "status_changed_at" = "last_modified_at";--> statement-breakpoint
ALTER TABLE "registration"."payments" ALTER COLUMN "opened_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "registration"."payments" ALTER COLUMN "status_changed_at" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "payments_status_idx" ON "registration"."payments" USING btree ("status","status_changed_at");
