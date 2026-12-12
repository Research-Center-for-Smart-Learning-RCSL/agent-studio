ALTER TABLE "classes" ALTER COLUMN "counted_inputs" SET DEFAULT '["text","next_button","touch","attachment"]'::jsonb;--> statement-breakpoint
-- The old kinds mixed inputs the student gave with turns the client sends by itself. next_step becomes next_button,
-- belly_touched becomes touch, and timeout is dropped; a class left with nothing takes the new default.
UPDATE "classes" SET "counted_inputs" = COALESCE(
  (
    SELECT jsonb_agg(v.kind ORDER BY v.ord)
    FROM (VALUES ('text', 1), ('next_button', 2), ('touch', 3), ('attachment', 4)) AS v(kind, ord)
    WHERE ("classes"."counted_inputs" @> '["text"]'::jsonb AND v.kind = 'text')
       OR ("classes"."counted_inputs" @> '["next_step"]'::jsonb AND v.kind = 'next_button')
       OR ("classes"."counted_inputs" @> '["belly_touched"]'::jsonb AND v.kind = 'touch')
       OR ("classes"."counted_inputs" @> '["attachment"]'::jsonb AND v.kind = 'attachment')
  ),
  '["text","next_button","touch","attachment"]'::jsonb
);
