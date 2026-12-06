ALTER TABLE "user_settings" ALTER COLUMN "rename_pattern" SET DEFAULT '{Platform}/{Title} ({Region})';
--> statement-breakpoint
-- Existing installs relied on the implicit platform folder: make it explicit so their paths do not change.
-- A pattern the old rules rejected (empty, or with a slash) was rendered as the title in the platform folder: that is the new default.
-- Rows that already start with {Platform}/ are left alone, so running this again changes nothing.
UPDATE "user_settings" SET "rename_pattern" = CASE
  WHEN btrim("rename_pattern") = '' OR position('/' in "rename_pattern") > 0 OR position('\' in "rename_pattern") > 0 THEN '{Platform}/{Title} ({Region})'
  ELSE '{Platform}/' || "rename_pattern"
END
WHERE lower(left("rename_pattern", 11)) <> '{platform}/';
