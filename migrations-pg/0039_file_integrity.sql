CREATE TABLE "file_integrity" (
	"game_file_id" text PRIMARY KEY NOT NULL,
	"game_id" text NOT NULL,
	"status" text NOT NULL,
	"source" text NOT NULL,
	"checksum" text,
	"size_bytes" bigint,
	"mtime_ms" bigint,
	"detail" text,
	"checked_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "file_integrity" ADD CONSTRAINT "file_integrity_game_file_id_game_files_id_fk" FOREIGN KEY ("game_file_id") REFERENCES "public"."game_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_integrity" ADD CONSTRAINT "file_integrity_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "file_integrity_game_id_idx" ON "file_integrity" USING btree ("game_id");