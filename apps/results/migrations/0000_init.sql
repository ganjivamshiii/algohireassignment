CREATE SCHEMA "results";
--> statement-breakpoint
CREATE TABLE "results"."candidates" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"application_no" text NOT NULL,
	"name" text NOT NULL,
	"dob" date NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "candidates_application_no_unique" UNIQUE("application_no")
);
--> statement-breakpoint
CREATE TABLE "results"."department_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"department_id" text NOT NULL,
	"seq" integer NOT NULL,
	"revision_no" integer NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"last_error" text,
	"delivered_at" timestamp with time zone,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "delivery_dept_seq" UNIQUE("department_id","seq")
);
--> statement-breakpoint
CREATE TABLE "results"."departments" (
	"id" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"vacancies" integer NOT NULL,
	"webhook_url" text NOT NULL,
	"secret" text NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "results"."inbox" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"type" text NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "results"."merit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revision_id" uuid NOT NULL,
	"application_no" text NOT NULL,
	"rank" integer NOT NULL,
	"raw" numeric(7, 2) NOT NULL,
	"normalised" numeric(7, 2) NOT NULL,
	"wrong" smallint NOT NULL,
	"department_id" text,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "merit_natural_key" UNIQUE("revision_id","application_no")
);
--> statement-breakpoint
CREATE TABLE "results"."norm_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"norm_version_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"reason" text NOT NULL,
	"snapshot_key" text NOT NULL,
	"sha256" text NOT NULL,
	"count" integer NOT NULL,
	"keys" jsonb NOT NULL,
	"imported_at" timestamp with time zone NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "norm_imports_norm_version_id_unique" UNIQUE("norm_version_id")
);
--> statement-breakpoint
CREATE TABLE "results"."outbox" (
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
CREATE TABLE "results"."result_lookup" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"application_no" text NOT NULL,
	"revision_no" integer NOT NULL,
	"visible_from" timestamp with time zone NOT NULL,
	"dob" date NOT NULL,
	"payload" jsonb NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "result_lookup_natural_key" UNIQUE("application_no","revision_no")
);
--> statement-breakpoint
CREATE TABLE "results"."revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revision_no" integer NOT NULL,
	"norm_version_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"publish_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"merit_hash" text NOT NULL,
	"candidates" integer NOT NULL,
	"changed" integer,
	"published_at" timestamp with time zone,
	"created_by" text DEFAULT 'system' NOT NULL,
	"last_modified_by" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "revisions_revision_no_unique" UNIQUE("revision_no")
);
--> statement-breakpoint
CREATE INDEX "delivery_due_idx" ON "results"."department_deliveries" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "merit_rank_idx" ON "results"."merit" USING btree ("revision_id","rank");--> statement-breakpoint
CREATE INDEX "outbox_unpublished_idx" ON "results"."outbox" USING btree ("seq") WHERE published_at is null;--> statement-breakpoint
CREATE INDEX "outbox_type_idx" ON "results"."outbox" USING btree ("type","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "one_scheduled_revision" ON "results"."revisions" USING btree ("status") WHERE status = 'SCHEDULED';