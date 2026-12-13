CREATE TABLE "retired_class_codes" (
	"code" text PRIMARY KEY NOT NULL,
	"class_id" uuid NOT NULL,
	"retired_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "retired_class_codes" ADD CONSTRAINT "retired_class_codes_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "retired_class_codes_class_idx" ON "retired_class_codes" USING btree ("class_id");--> statement-breakpoint
CREATE INDEX "audit_action_created_idx" ON "audit_events" USING btree ("action","created_at");