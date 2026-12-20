CREATE TABLE "class_agent_thresholds" (
	"class_id" uuid NOT NULL,
	"agent_id" text NOT NULL,
	"red_threshold" integer NOT NULL,
	"yellow_threshold" integer NOT NULL,
	CONSTRAINT "class_agent_thresholds_class_id_agent_id_pk" PRIMARY KEY("class_id","agent_id"),
	CONSTRAINT "class_agent_thresholds_ordered" CHECK ("class_agent_thresholds"."red_threshold" >= 0 and "class_agent_thresholds"."yellow_threshold" >= "class_agent_thresholds"."red_threshold")
);
--> statement-breakpoint
ALTER TABLE "class_agent_thresholds" ADD CONSTRAINT "class_agent_thresholds_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "class_agent_thresholds" ADD CONSTRAINT "class_agent_thresholds_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "class_agent_thresholds_agent_idx" ON "class_agent_thresholds" USING btree ("agent_id");