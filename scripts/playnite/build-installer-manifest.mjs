import console from "node:console";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import process from "node:process";
import { buildInstallerManifest, stableVersionFromTag } from "./installer-manifest-lib.mjs";

// Usage: node scripts/playnite/build-installer-manifest.mjs <tag> <owner/repo> <output-file>
// Reads the repository's releases through `gh api` (GH_TOKEN) and writes the manifest.
const [tag, repo, output] = process.argv.slice(2);
if (!tag || !repo || !output || !stableVersionFromTag(tag)) {
  console.error("Usage: build-installer-manifest.mjs vX.Y.Z <owner/repo> <output-file>");
  process.exit(1);
}

// --paginate --slurp wraps every page in one array: pages of releases, flattened below.
const raw = execFileSync(
  "gh",
  ["api", "--paginate", "--slurp", `repos/${repo}/releases?per_page=100`],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
);
const releases = JSON.parse(raw)
  .flat()
  .map((r) => ({
    tag: r.tag_name,
    draft: r.draft,
    date: (r.published_at ?? r.created_at).slice(0, 10),
    assets: r.assets.map((a) => a.name),
  }));

// A release is listed once its package is attached; the current one is added explicitly because
// its asset is uploaded in the same job.
if (!releases.some((r) => r.tag === tag)) {
  releases.push({ tag, draft: false, date: new Date().toISOString().slice(0, 10), assets: [] });
}

fs.writeFileSync(output, buildInstallerManifest(releases, repo, tag));
console.log(`Wrote ${output}`);
