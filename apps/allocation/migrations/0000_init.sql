CREATE SCHEMA "allocation";
--> statement-breakpoint
CREATE TABLE "allocation"."admit_cards" (
	"applicant_id" uuid NOT NULL,
	"assignment_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"status" text NOT NULL,
	"run_id" uuid,
	"chunk_no" integer,
	"photo_version" integer,
	"pdf_key" text,
	"qr_token" text NOT NULL,
	"generated_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoke_reason" text,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "admit_cards_qr_token_unique" UNIQUE("qr_token"),
	CONSTRAINT "card_applicant_version" UNIQUE("applicant_id","version")
);
--> statement-breakpoint
CREATE TABLE "allocation"."allocation_runs" (
	"kind" text NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"input_hash" text,
	"result_hash" text,
	"status" text NOT NULL,
	"assigned" integer,
	"unallocated" integer,
	"outside_preference" integer,
	"detail" jsonb,
	"finished_at" timestamp with time zone,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "allocation"."candidates" (
	"applicant_id" uuid NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"application_no" text NOT NULL,
	"name" text NOT NULL,
	"dob" date NOT NULL,
	"district_prefs" smallint[] NOT NULL,
	"pwd" boolean NOT NULL,
	"needs_scribe" boolean NOT NULL,
	"applied_at" timestamp with time zone NOT NULL,
	"photo_key" text,
	"photo_version" integer NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "candidates_applicant_id_unique" UNIQUE("applicant_id")
);
--> statement-breakpoint
CREATE TABLE "allocation"."card_runs" (
	"status" text NOT NULL,
	"total" integer NOT NULL,
	"chunks" integer NOT NULL,
	"finished_at" timestamp with time zone,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "allocation"."centres" (
	"code" text NOT NULL,
	"district_id" smallint NOT NULL,
	"name" text NOT NULL,
	"address" text NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"cancelled_at" timestamp with time zone,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "centres_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "allocation"."inbox" (
	"event_id" uuid NOT NULL,
	"type" text NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "inbox_event_id_unique" UNIQUE("event_id")
);
--> statement-breakpoint
CREATE TABLE "allocation"."outbox" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"event_id" uuid NOT NULL,
	"type" text NOT NULL,
	"version" integer NOT NULL,
	"aggregate_id" text NOT NULL,
	"payload" jsonb NOT NULL,
	"trace_id" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"published_at" timestamp with time zone,
	"uid" uuid DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "outbox_event_id_unique" UNIQUE("event_id"),
	CONSTRAINT "outbox_uid_unique" UNIQUE("uid")
);
--> statement-breakpoint
CREATE TABLE "allocation"."photo_updates" (
	"applicant_id" uuid NOT NULL,
	"photo_key" text NOT NULL,
	"photo_version" integer NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "photo_updates_applicant_id_unique" UNIQUE("applicant_id")
);
--> statement-breakpoint
CREATE TABLE "allocation"."seat_assignments" (
	"applicant_id" uuid NOT NULL,
	"seat_id" bigint NOT NULL,
	"centre_id" uuid NOT NULL,
	"shift_id" smallint NOT NULL,
	"run_id" uuid NOT NULL,
	"preference_rank" smallint NOT NULL,
	"status" text NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "allocation"."seats" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"centre_id" uuid NOT NULL,
	"shift_id" smallint NOT NULL,
	"seat_no" integer NOT NULL,
	"ground_floor" boolean NOT NULL,
	"uid" uuid DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "seats_uid_unique" UNIQUE("uid"),
	CONSTRAINT "seats_centre_shift_no" UNIQUE("centre_id","shift_id","seat_no")
);
--> statement-breakpoint
CREATE TABLE "allocation"."shifts" (
	"id" smallint PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"uid" uuid DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "shifts_uid_unique" UNIQUE("uid")
);
--> statement-breakpoint
CREATE TABLE "allocation"."snapshots_imported" (
	"snapshot_id" uuid NOT NULL,
	"sha256" text NOT NULL,
	"count" integer NOT NULL,
	"imported_at" timestamp with time zone NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "snapshots_imported_snapshot_id_unique" UNIQUE("snapshot_id")
);
--> statement-breakpoint
CREATE TABLE "allocation"."unallocated" (
	"run_id" uuid NOT NULL,
	"applicant_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "allocation"."seat_assignments" ADD CONSTRAINT "seat_assignments_seat_id_seats_id_fk" FOREIGN KEY ("seat_id") REFERENCES "allocation"."seats"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocation"."seats" ADD CONSTRAINT "seats_centre_id_centres_id_fk" FOREIGN KEY ("centre_id") REFERENCES "allocation"."centres"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocation"."seats" ADD CONSTRAINT "seats_shift_id_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "allocation"."shifts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "card_one_live_per_applicant" ON "allocation"."admit_cards" USING btree ("applicant_id") WHERE status <> 'REVOKED';--> statement-breakpoint
CREATE INDEX "card_run_chunk_idx" ON "allocation"."admit_cards" USING btree ("run_id","chunk_no","status");--> statement-breakpoint
CREATE INDEX "card_status_idx" ON "allocation"."admit_cards" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "one_commit_per_snapshot" ON "allocation"."allocation_runs" USING btree ("snapshot_id") WHERE kind = 'COMMIT' and status <> 'FAILED';--> statement-breakpoint
CREATE INDEX "outbox_unpublished_idx" ON "allocation"."outbox" USING btree ("id") WHERE published_at is null;--> statement-breakpoint
CREATE INDEX "outbox_type_idx" ON "allocation"."outbox" USING btree ("type","id");--> statement-breakpoint
CREATE UNIQUE INDEX "assign_one_seat_per_applicant" ON "allocation"."seat_assignments" USING btree ("applicant_id") WHERE status = 'ACTIVE';--> statement-breakpoint
CREATE UNIQUE INDEX "assign_one_applicant_per_seat" ON "allocation"."seat_assignments" USING btree ("seat_id") WHERE status = 'ACTIVE';--> statement-breakpoint
CREATE INDEX "assign_centre_idx" ON "allocation"."seat_assignments" USING btree ("centre_id","status");