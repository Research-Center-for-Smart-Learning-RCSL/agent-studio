CREATE TABLE "announcements" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "announcements_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"title" jsonb NOT NULL,
	"body" jsonb NOT NULL,
	"banner" boolean DEFAULT false NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "announcements_published_idx" ON "announcements" USING btree ("published_at");
--> statement-breakpoint
INSERT INTO "announcements" ("title", "body", "banner") VALUES (
	$json${"zh-Hant": "11/30 起 Agent 一律在 Studio 編輯", "en": "From 11/30, edit agents in Studio only", "pl": "Od 30.11 agenci są edytowani tylko w Studio"}$json$::jsonb,
	$json${"zh-Hant": "OpenAI 平台的 reusable prompts 將於 2026-11-30 停用，舊的 OpenAI 來源也不再提供。從這一天起，所有 Agent 都由 Studio 提供，並沿用原本的 ID。\n\n之後請都在 Studio 編輯 Agent。平台上的修改不會再同步進來；Agent 內容最後一次從平台同步的時間，請見本頁上方。\n\n如有任何問題，請聯絡管理員。", "en": "OpenAI reusable prompts are retired on 2026-11-30, and the old OpenAI source is no longer offered. From that day every agent is served by Studio and keeps its original ID.\n\nPlease edit agents in Studio from now on. Changes made on the OpenAI platform are no longer synced; the time of the last sync is shown at the top of this page.\n\nIf you have any questions, contact an administrator.", "pl": "Prompty wielokrotnego użytku OpenAI zostają wyłączone 30 listopada 2026, a dotychczasowe źródło OpenAI nie będzie już dostępne. Od tego dnia wszyscy agenci są udostępniani przez Studio i zachowują swoje dotychczasowe identyfikatory.\n\nOd teraz edytuj agentów w Studio. Zmiany wprowadzone na platformie OpenAI nie są już synchronizowane; czas ostatniej synchronizacji widać u góry tej strony.\n\nW razie pytań skontaktuj się z administratorem."}$json$::jsonb,
	true
);
