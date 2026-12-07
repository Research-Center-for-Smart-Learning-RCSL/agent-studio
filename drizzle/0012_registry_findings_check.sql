ALTER TABLE "registry_findings" ADD COLUMN "check_result" text;--> statement-breakpoint
ALTER TABLE "registry_findings" ADD COLUMN "checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "registry_findings" ADD CONSTRAINT "registry_findings_check_result" CHECK ("registry_findings"."check_result" is null or "registry_findings"."check_result" in ('refused', 'unknown_project'));