CREATE TABLE "ddl_hoster_usage" (
	"id" text PRIMARY KEY NOT NULL,
	"downloader_id" text NOT NULL,
	"hoster" text NOT NULL,
	"day" text NOT NULL,
	"bytes" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ddl_hoster_usage" ADD CONSTRAINT "ddl_hoster_usage_downloader_id_downloaders_id_fk" FOREIGN KEY ("downloader_id") REFERENCES "public"."downloaders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ddl_hoster_usage_downloader_idx" ON "ddl_hoster_usage" USING btree ("downloader_id");