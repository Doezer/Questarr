/**
 * Linux compatibility helpers for the library, wishlist and Discover filters.
 *
 * Only IGDB platform data is used: a game is "native" when IGDB lists Linux (or SteamOS) among
 * its platforms. A game with no platform data at all is "unknown", which is kept distinct from
 * "no" (platforms known, none of them Linux) so incomplete metadata is not mistaken for a Windows-only game.
 */

export type LinuxSupport = "native" | "unknown" | "no";

/** The filter modes offered in the UI. */
export const LINUX_FILTER_MODES = ["all", "native", "native-or-unknown"] as const;
export type LinuxFilterMode = (typeof LINUX_FILTER_MODES)[number];

export const LINUX_FILTER_LABELS: Record<LinuxFilterMode, string> = {
  all: "Any platform support",
  native: "Native Linux only",
  "native-or-unknown": "Native Linux or unknown",
};

const LINUX_PLATFORM_NAMES = new Set(["linux", "steamos"]);

export function isLinuxFilterMode(value: unknown): value is LinuxFilterMode {
  return typeof value === "string" && (LINUX_FILTER_MODES as readonly string[]).includes(value);
}

/** Classify a game from its IGDB platform names. */
export function getLinuxSupport(platforms: readonly string[] | null | undefined): LinuxSupport {
  if (!Array.isArray(platforms) || platforms.length === 0) return "unknown";
  return platforms.some((name) => LINUX_PLATFORM_NAMES.has(name.trim().toLowerCase()))
    ? "native"
    : "no";
}

/** Whether a game passes the selected Linux filter. */
export function matchesLinuxFilter(
  platforms: readonly string[] | null | undefined,
  mode: LinuxFilterMode
): boolean {
  if (mode === "all") return true;
  const support = getLinuxSupport(platforms);
  return mode === "native" ? support === "native" : support !== "no";
}
