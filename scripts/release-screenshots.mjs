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

// First-parent history: merge and squash commits name their PR in the subject; a rebase merge
// does not, so those commits are resolved to their PR through the API.
const log = run("git", ["log", "--first-parent", "--format=%H%x1f%s", `${prevTag}..${newTag}`]);
const numbers = new Set();
let failed = false;
for (const line of log ? log.split("\n") : []) {
  const [sha, subject] = line.split("\x1f");
  const n =
    subject.match(/^Merge pull request #(\d+)/)?.[1] ?? subject.match(/\(#(\d+)\)\s*$/)?.[1];
  if (n) {
    numbers.add(Number(n));
    continue;
  }
  try {
    const found = run("gh", [
      "api",
      `repos/${repo}/commits/${sha}/pulls`,
      "--jq",
      ".[] | select(.merged_at != null) | .number",
    ]);
    for (const number of found ? found.split("\n") : []) numbers.add(Number(number));
  } catch {
    console.error(`Could not find the pull request of commit ${sha.slice(0, 7)}`);
    failed = true;
  }
}

const prs = [];
for (const number of [...numbers].sort((a, b) => a - b)) {
  try {
    const info = JSON.parse(
      run("gh", ["api", `repos/${repo}/pulls/${number}`, "--jq", "{title,body}"])
    );
    prs.push({ number, title: info.title, images: extractImages(info.body) });
  } catch {
    console.error(`Could not read pull request #${number}`);
    failed = true;
  }
}

// A partial gallery would look complete, so a failure is reported to the workflow instead.
if (failed) process.exit(1);
process.stdout.write(renderGallery(prs));
