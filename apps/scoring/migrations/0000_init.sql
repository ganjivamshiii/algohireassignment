CREATE SCHEMA "scoring";
--> statement-breakpoint
CREATE TABLE "scoring"."answer_key_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"key_id" uuid NOT NULL,
	"q" smallint NOT NULL,
	"accepted" text[] NOT NULL,
	"dropped" boolean DEFAULT false NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "answer_key_items_natural_key" UNIQUE("key_id","q")
);
--> statement-breakpoint
CREATE TABLE "scoring"."answer_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"shift_id" smallint NOT NULL,
	"version" integer NOT NULL,
	"status" text NOT NULL,
	"reason" text NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "key_shift_version" UNIQUE("shift_id","version")
);
--> statement-breakpoint
CREATE TABLE "scoring"."attendance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"application_no" text NOT NULL,
	"centre_code" text NOT NULL,
	"shift_id" smallint NOT NULL,
	"status" text NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "attendance_application_no_unique" UNIQUE("application_no")
);
--> statement-breakpoint
CREATE TABLE "scoring"."candidates" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"application_no" text NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "candidates_application_no_unique" UNIQUE("application_no")
);
--> statement-breakpoint
CREATE TABLE "scoring"."inbox" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"type" text NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scoring"."normalisation_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer NOT NULL,
	"keys" jsonb NOT NULL,
	"stats" jsonb NOT NULL,
	"reason" text NOT NULL,
	"candidates" integer NOT NULL,
	"snapshot_key" text NOT NULL,
	"sha256" text NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "normalisation_versions_version_unique" UNIQUE("version")
);
--> statement-breakpoint
CREATE TABLE "scoring"."normalised_scores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"norm_version_id" uuid NOT NULL,
	"application_no" text NOT NULL,
	"score_id" uuid NOT NULL,
	"raw" numeric(7, 2) NOT NULL,
	"normalised" numeric(7, 2) NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "normalised_scores_natural_key" UNIQUE("norm_version_id","application_no")
);
--> statement-breakpoint
CREATE TABLE "scoring"."objection_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"shift_id" smallint NOT NULL,
	"q" smallint NOT NULL,
	"decision" text NOT NULL,
	"accepted" text[],
	"dropped" boolean DEFAULT false NOT NULL,
	"decided_by" text NOT NULL,
	"decided_at" timestamp with time zone NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "objection_decisions_natural_key" UNIQUE("shift_id","q")
);
--> statement-breakpoint
CREATE TABLE "scoring"."objections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"applicant_id" uuid NOT NULL,
	"application_no" text NOT NULL,
	"shift_id" smallint NOT NULL,
	"q" smallint NOT NULL,
	"claimed_answer" text NOT NULL,
	"status" text NOT NULL,
	"payment_id" uuid,
	"decided_at" timestamp with time zone,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "one_objection_per_question" UNIQUE("application_no","shift_id","q")
);
--> statement-breakpoint
CREATE TABLE "scoring"."outbox" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seq" bigserial NOT NULL,
	"type" text NOT NULL,
	"version" integer NOT NULL,
	"aggregate_id" text NOT NULL,
	"payload" jsonb NOT NULL,
	"trace_id" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"published_at" timestamp with time zone,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "outbox_seq_unique" UNIQUE("seq")
);
--> statement-breakpoint
CREATE TABLE "scoring"."processes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"state" text NOT NULL,
	"reason" text NOT NULL,
	"detail" jsonb,
	"norm_version_id" uuid,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scoring"."rejected_images" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sha256" text NOT NULL,
	"image_key" text NOT NULL,
	"reason" text NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "rejected_images_sha256_unique" UNIQUE("sha256")
);
--> statement-breakpoint
CREATE TABLE "scoring"."rescore_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"run_id" uuid NOT NULL,
	"sheet_id" uuid NOT NULL,
	"chunk_no" integer NOT NULL,
	"status" text NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "rescore_items_natural_key" UNIQUE("run_id","sheet_id")
);
--> statement-breakpoint
CREATE TABLE "scoring"."rescore_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"process_id" uuid,
	"shift_id" smallint NOT NULL,
	"key_id" uuid NOT NULL,
	"total" integer NOT NULL,
	"status" text NOT NULL,
	"finished_at" timestamp with time zone,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scoring"."scores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sheet_id" uuid NOT NULL,
	"application_no" text NOT NULL,
	"shift_id" smallint NOT NULL,
	"key_id" uuid NOT NULL,
	"raw" numeric(7, 2) NOT NULL,
	"correct" smallint NOT NULL,
	"wrong" smallint NOT NULL,
	"blank" smallint NOT NULL,
	"dropped_awarded" smallint NOT NULL,
	"computed_at" timestamp with time zone NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "score_sheet_key" UNIQUE("sheet_id","key_id")
);
--> statement-breakpoint
CREATE TABLE "scoring"."sheet_conflicts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"application_no" text NOT NULL,
	"existing_sha" text NOT NULL,
	"new_sha" text NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scoring"."sheets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sha256" text NOT NULL,
	"image_key" text NOT NULL,
	"application_no" text NOT NULL,
	"shift_id" smallint NOT NULL,
	"centre_code" text NOT NULL,
	"read_status" text NOT NULL,
	"responses" text,
	"read_by" text,
	"reviewed_by" text,
	"flag" text,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "sheets_sha256_unique" UNIQUE("sha256"),
	CONSTRAINT "sheets_application_no_unique" UNIQUE("application_no")
);
--> statement-breakpoint
CREATE TABLE "scoring"."upload_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"hub_id" text NOT NULL,
	"batch_ref" text NOT NULL,
	"sheet_count" integer NOT NULL,
	"manifest" jsonb NOT NULL,
	"status" text NOT NULL,
	"completed_at" timestamp with time zone,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "batch_hub_ref" UNIQUE("hub_id","batch_ref")
);
--> statement-breakpoint
CREATE TABLE "scoring"."upload_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"batch_id" uuid NOT NULL,
	"sheet_no" integer NOT NULL,
	"sha256" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "upload_items_natural_key" UNIQUE("batch_id","sheet_no")
);
--> statement-breakpoint
ALTER TABLE "scoring"."answer_key_items" ADD CONSTRAINT "answer_key_items_key_id_answer_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "scoring"."answer_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scoring"."scores" ADD CONSTRAINT "scores_sheet_id_sheets_id_fk" FOREIGN KEY ("sheet_id") REFERENCES "scoring"."sheets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scoring"."scores" ADD CONSTRAINT "scores_key_id_answer_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "scoring"."answer_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "one_final_key_per_shift" ON "scoring"."answer_keys" USING btree ("shift_id") WHERE status = 'FINAL';--> statement-breakpoint
CREATE INDEX "objections_q_idx" ON "scoring"."objections" USING btree ("shift_id","q","status");--> statement-breakpoint
CREATE INDEX "outbox_unpublished_idx" ON "scoring"."outbox" USING btree ("seq") WHERE published_at is null;--> statement-breakpoint
CREATE INDEX "outbox_type_idx" ON "scoring"."outbox" USING btree ("type","seq");--> statement-breakpoint
CREATE INDEX "rescore_chunk_idx" ON "scoring"."rescore_items" USING btree ("run_id","chunk_no","status");--> statement-breakpoint
CREATE INDEX "scores_key_idx" ON "scoring"."scores" USING btree ("key_id");--> statement-breakpoint
CREATE INDEX "sheets_shift_idx" ON "scoring"."sheets" USING btree ("shift_id","read_status");--> statement-breakpoint
CREATE INDEX "upload_items_sha" ON "scoring"."upload_items" USING btree ("sha256");