CREATE TABLE "game_soundtrack_tracks" (
	"game_id" text NOT NULL,
	"path" text NOT NULL,
	"size" bigint NOT NULL,
	"modified_at" bigint NOT NULL,
	"title" text,
	"artist" text,
	"album" text,
	"disc_no" integer,
	"track_no" integer
);
--> statement-breakpoint
ALTER TABLE "game_soundtrack_tracks" ADD CONSTRAINT "game_soundtrack_tracks_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "game_soundtrack_tracks_game_path_idx" ON "game_soundtrack_tracks" USING btree ("game_id","path");