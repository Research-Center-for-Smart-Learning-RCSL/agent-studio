ALTER TABLE "roster" ADD COLUMN "pending_email" text;--> statement-breakpoint
ALTER TABLE "roster" ADD COLUMN "invite_generation" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "roster_active_pending_email_uq" ON "roster" USING btree ("class_id","pending_email") WHERE "roster"."removed_at" is null and "roster"."pending_email" is not null;