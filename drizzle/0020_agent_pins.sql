CREATE TABLE "agent_pins" (
	"user_email" text NOT NULL,
	"agent_id" text NOT NULL,
	CONSTRAINT "agent_pins_user_email_agent_id_pk" PRIMARY KEY("user_email","agent_id")
);
--> statement-breakpoint
ALTER TABLE "agent_pins" ADD CONSTRAINT "agent_pins_user_email_users_email_fk" FOREIGN KEY ("user_email") REFERENCES "public"."users"("email") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_pins" ADD CONSTRAINT "agent_pins_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_pins_agent_idx" ON "agent_pins" USING btree ("agent_id");