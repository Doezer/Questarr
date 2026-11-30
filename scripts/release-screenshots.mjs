import { execFileSync } from "node:child_process";
import console from "node:console";
import process from "node:process";
import { extractImages, renderGallery } from "./release-screenshots-lib.mjs";

// Usage: node scripts/release-screenshots.mjs <previous-tag> <new-tag> [repo]
// Prints a Markdown gallery of the screenshots found in the bodies of the pull requests merged
// between the two tags, so they can be appended to the draft release notes of a stable release.
const [prevTag, newTag, repo = process.env.GITHUB_REPOSITORY] = process.argv.slice(2);
if (!prevTag || !newTag) {
  console.error("Usage: node scripts/release-screenshots.mjs <previous-tag> <new-tag> [repo]");
  process.exit(1);
}

const run = (cmd, args) =>
  execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();

const subjects = run("git", ["log", "--first-parent", "--format=%s", `${prevTag}..${newTag}`]);
const numbers = new Set();
for (const subject of subjects ? subjects.split("\n") : []) {
  const n =
    subject.match(/^Merge pull request #(\d+)/)?.[1] ?? subject.match(/\(#(\d+)\)\s*$/)?.[1];
  if (n) numbers.add(Number(n));
}

const prs = [];
for (const number of [...numbers].sort((a, b) => a - b)) {
  try {
    const info = JSON.parse(
      run("gh", ["api", `repos/${repo}/pulls/${number}`, "--jq", "{title,body}"])
    );
    prs.push({ number, title: info.title, images: extractImages(info.body) });
  } catch {
    console.error(`Skipping #${number}: could not read the pull request`);
  }
}

process.stdout.write(renderGallery(prs));
