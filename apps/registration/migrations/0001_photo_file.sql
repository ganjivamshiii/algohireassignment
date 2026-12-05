ALTER TABLE "registration"."applicants" ADD COLUMN "photo_file" text;--> statement-breakpoint
-- Keep only the file name; the folder is added by code (files.ts).
UPDATE "registration"."applicants" SET "photo_file" = regexp_replace("photo_key", '^.*/', '') WHERE "photo_key" IS NOT NULL;
