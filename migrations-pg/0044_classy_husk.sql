CREATE TABLE "planned_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"game_id" text NOT NULL,
	"starts_at" bigint NOT NULL,
	"duration_minutes" integer DEFAULT 120 NOT NULL,
	"invitees" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"notes" text,
	"created_at" bigint DEFAULT (EXTRACT(EPOCH FROM now()) * 1000)::bigint,
	"updated_at" bigint DEFAULT (EXTRACT(EPOCH FROM now()) * 1000)::bigint
);
--> statement-breakpoint
ALTER TABLE "planned_sessions" ADD CONSTRAINT "planned_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planned_sessions" ADD CONSTRAINT "planned_sessions_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "planned_sessions_user_starts_idx" ON "planned_sessions" USING btree ("user_id","starts_at");--> statement-breakpoint
CREATE INDEX "planned_sessions_game_idx" ON "planned_sessions" USING btree ("game_id");