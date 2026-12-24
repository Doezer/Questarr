// Pure helpers for the Playnite add-on installer manifest (InstallerManifest.yaml).
// Playnite reads this file to list the versions of an extension and to offer updates.

export const ADDON_ID = "Questarr_Integration";
export const PEXT_REQUIRED_API_VERSION = "6.0.0";

const STABLE_VERSION = /^\d+\.\d+\.\d+$/;

/** Version of the `vX.Y.Z` tag of a stable release, or null for any other tag. */
export function stableVersionFromTag(tag) {
  const version = String(tag ?? "").replace(/^v/, "");
  return STABLE_VERSION.test(version) ? version : null;
}

export function pextFileName(version) {
  return `${ADDON_ID}_${version.replace(/\./g, "_")}.pext`;
}

export function pextUrl(repo, tag, version) {
  return `https://github.com/${repo}/releases/download/${tag}/${pextFileName(version)}`;
}

function compareVersions(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

/**
 * Build the installer manifest from releases that carry a .pext asset.
 * `releases` items: { tag, date (YYYY-MM-DD), draft, assets: string[] (file names) }.
 * Draft releases are only listed when they are the one being published (`currentTag`).
 */
export function buildInstallerManifest(releases, repo, currentTag) {
  const packages = [];
  for (const release of releases) {
    const version = stableVersionFromTag(release.tag);
    if (!version) continue;
    if (release.draft && release.tag !== currentTag) continue;
    if (!release.assets.includes(pextFileName(version)) && release.tag !== currentTag) continue;
    packages.push({
      version,
      date: release.date,
      url: pextUrl(repo, release.tag, version),
      changelogUrl: `https://github.com/${repo}/releases/tag/${release.tag}`,
    });
  }
  packages.sort((a, b) => compareVersions(b.version, a.version));

  const lines = [`AddonId: ${ADDON_ID}`, "Packages:"];
  for (const p of packages) {
    lines.push(
      `  - Version: ${p.version}`,
      `    RequiredApiVersion: ${PEXT_REQUIRED_API_VERSION}`,
      `    ReleaseDate: ${p.date}`,
      `    PackageUrl: ${p.url}`,
      "    Changelog:",
      `      - "Release notes: ${p.changelogUrl}"`
    );
  }
  return `${lines.join("\n")}\n`;
}
