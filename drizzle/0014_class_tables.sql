CREATE TABLE "class_agents" (
	"class_id" uuid NOT NULL,
	"agent_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "class_agents_class_id_agent_id_pk" PRIMARY KEY("class_id","agent_id")
);
--> statement-breakpoint
CREATE TABLE "class_teachers" (
	"class_id" uuid NOT NULL,
	"teacher_email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "class_teachers_class_id_teacher_email_pk" PRIMARY KEY("class_id","teacher_email")
);
--> statement-breakpoint
CREATE TABLE "classes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"created_by" text,
	"class_code" text NOT NULL,
	"red_threshold" integer DEFAULT 3 NOT NULL,
	"yellow_threshold" integer DEFAULT 6 NOT NULL,
	"stats_from" date,
	"stats_to" date,
	"counted_inputs" jsonb DEFAULT '["text","next_step","belly_touched","timeout","attachment"]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "classes_thresholds_ordered" CHECK ("classes"."red_threshold" >= 0 and "classes"."yellow_threshold" >= "classes"."red_threshold"),
	CONSTRAINT "classes_period_ordered" CHECK ("classes"."stats_from" is null or "classes"."stats_to" is null or "classes"."stats_from" <= "classes"."stats_to")
);
--> statement-breakpoint
CREATE TABLE "roster" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"class_id" uuid NOT NULL,
	"student_no" text NOT NULL,
	"name" text NOT NULL,
	"invite_hash" text NOT NULL,
	"bound_email" text,
	"bound_sub" text,
	"bound_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "class_agents" ADD CONSTRAINT "class_agents_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "class_agents" ADD CONSTRAINT "class_agents_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "class_teachers" ADD CONSTRAINT "class_teachers_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "class_teachers" ADD CONSTRAINT "class_teachers_teacher_email_users_email_fk" FOREIGN KEY ("teacher_email") REFERENCES "public"."users"("email") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "classes" ADD CONSTRAINT "classes_created_by_users_email_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("email") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roster" ADD CONSTRAINT "roster_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roster" ADD CONSTRAINT "roster_bound_email_users_email_fk" FOREIGN KEY ("bound_email") REFERENCES "public"."users"("email") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "class_agents_agent_idx" ON "class_agents" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "class_teachers_teacher_idx" ON "class_teachers" USING btree ("teacher_email");--> statement-breakpoint
CREATE UNIQUE INDEX "classes_class_code_uq" ON "classes" USING btree ("class_code");--> statement-breakpoint
CREATE UNIQUE INDEX "roster_invite_hash_uq" ON "roster" USING btree ("invite_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "roster_active_student_no_uq" ON "roster" USING btree ("class_id","student_no") WHERE "roster"."removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "roster_active_bound_email_uq" ON "roster" USING btree ("class_id","bound_email") WHERE "roster"."removed_at" is null;--> statement-breakpoint
CREATE INDEX "roster_bound_sub_idx" ON "roster" USING btree ("bound_sub");