ALTER TABLE "user_settings" ALTER COLUMN "rename_pattern" SET DEFAULT '{Platform}/{Title} ({Region})';
--> statement-breakpoint
-- Existing installs relied on the implicit platform folder: make it explicit so their paths do not change.
UPDATE "user_settings" SET "rename_pattern" = CASE WHEN btrim("rename_pattern") = '' THEN '{Platform}/{Title} ({Region})' ELSE '{Platform}/' || "rename_pattern" END WHERE position('/' in "rename_pattern") = 0;
