// Helpers for scripts/release-screenshots.mjs: pull the screenshots out of pull request bodies.

// Inline image; the destination may hold one level of balanced parentheses: ![a](x(1).png)
const MD_IMAGE = /!\[([^\]]*)\]\(\s*<?((?:[^()\s>]|\([^()\s]*\))+)>?(?:\s+"[^"]*")?\s*\)/g;
// Fenced code block: the closing fence repeats the opening character (at least as long, then only
// spaces or tabs); a backtick fence cannot have a backtick in its info string.
const FENCED_BLOCK =
  /^ {0,3}(?:(`{3,})(?![^\n]*`)[^\n]*\n[\s\S]*?(?:^ {0,3}\1`*[ \t]*$|(?![\s\S]))|(~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\2~*[ \t]*$|(?![\s\S])))/gm;
const HTML_IMAGE = /<img\b[^>]*>/gi;
const BADGE_HOST = /^https:\/\/(?:img\.shields\.io|badgen\.net|codecov\.io|api\.codacy\.com)\//i;
const BLOB_URL =
  /^https:\/\/github\.com\/([^/]+\/[^/]+)\/blob\/([0-9a-f]{7,40})\/([^?#]+)(?:\?raw=true)?$/i;

// A blob/<sha>/path?raw=true link is a redirect to raw.githubusercontent.com; link the final URL.
export const normalizeImageUrl = (url) => {
  const m = url.match(BLOB_URL);
  return m ? `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}` : url;
};

// Inline Markdown and HTML images of a pull request body (reference-style images are not used by
// the project), in order, without duplicates and without status badges.
export const extractImages = (body) => {
  const found = [];
  const add = (alt, url) => {
    if (!/^https:\/\//i.test(url) || BADGE_HOST.test(url)) return;
    found.push({ alt: alt.trim(), url: normalizeImageUrl(url) });
  };
  // Fenced code blocks are shown as text by GitHub, so images inside them are not screenshots.
  const text = (body ?? "").replace(FENCED_BLOCK, "");
  for (const m of text.matchAll(MD_IMAGE)) add(m[1], m[2]);
  for (const [tag] of text.matchAll(HTML_IMAGE)) {
    const src = tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];
    if (src) add(tag.match(/\balt\s*=\s*["']([^"']*)["']/i)?.[1] ?? "", src);
  }
  const seen = new Set();
  return found.filter(({ url }) => !seen.has(url) && seen.add(url));
};

// Characters that would end or break a Markdown link destination.
const escapeUrl = (url) =>
  url.replace(
    /[()<>\s]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`
  );

const escapeAlt = (s) => s.replace(/[[\]\r\n]+/g, " ").trim();

// Markdown gallery: one block per pull request with screenshots, then the ones without any.
export const renderGallery = (prs) => {
  const withImages = prs.filter((pr) => pr.images.length);
  const without = prs.filter((pr) => !pr.images.length);
  if (!withImages.length) return "";
  const out = [
    "## Screenshots",
    "",
    "_Collected from the merged pull requests of this release. Delete what should not ship before publishing._",
    "",
  ];
  for (const pr of withImages) {
    out.push(`### ${pr.title} (#${pr.number})`, "");
    for (const img of pr.images)
      out.push(`![${escapeAlt(img.alt) || `#${pr.number}`}](${escapeUrl(img.url)})`, "");
  }
  if (without.length) {
    out.push(
      "<details><summary>Pull requests without screenshots</summary>",
      "",
      ...without.map((pr) => `- ${pr.title} (#${pr.number})`),
      "",
      "</details>",
      ""
    );
  }
  return out.join("\n");
};
