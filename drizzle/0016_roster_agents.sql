CREATE TABLE "roster_agents" (
	"roster_id" uuid NOT NULL,
	"agent_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "roster_agents_roster_id_agent_id_pk" PRIMARY KEY("roster_id","agent_id")
);
--> statement-breakpoint
ALTER TABLE "roster_agents" ADD CONSTRAINT "roster_agents_roster_id_roster_id_fk" FOREIGN KEY ("roster_id") REFERENCES "public"."roster"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roster_agents" ADD CONSTRAINT "roster_agents_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "roster_agents_agent_idx" ON "roster_agents" USING btree ("agent_id");