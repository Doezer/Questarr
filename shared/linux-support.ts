/**
 * Linux compatibility helpers for the library, wishlist and Discover filters, the compatibility
 * badge and auto-search.
 *
 * Native support comes from IGDB platform data: a game is "native" when IGDB lists Linux (or
 * SteamOS) among its platforms. A game with no platform data at all is "unknown", which is kept
 * distinct from "no" (platforms known, none of them Linux) so incomplete metadata is not mistaken
 * for a Windows-only game. Compatibility layers come from ProtonDB tiers and Steam Deck status,
 * looked up from the Steam app id and stored on the game.
 */

export type LinuxSupport = "native" | "unknown" | "no";

/** The filter modes offered in the UI. */
export const LINUX_FILTER_MODES = [
  "all",
  "native",
  "native-or-proton",
  "native-or-unknown",
] as const;
export type LinuxFilterMode = (typeof LINUX_FILTER_MODES)[number];

export const LINUX_FILTER_LABELS: Record<LinuxFilterMode, string> = {
  all: "Any platform support",
  native: "Native Linux only",
  "native-or-proton": "Native or Proton-playable",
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

/** ProtonDB tiers, best first. "pending" means ProtonDB has too few reports to rate the game. */
export const PROTON_TIERS = ["platinum", "gold", "silver", "bronze", "borked", "pending"] as const;
export type ProtonTier = (typeof PROTON_TIERS)[number];

export const DECK_STATUSES = ["verified", "playable", "unsupported", "unknown"] as const;
export type DeckStatus = (typeof DECK_STATUSES)[number];

export function isProtonTier(value: unknown): value is ProtonTier {
  return typeof value === "string" && (PROTON_TIERS as readonly string[]).includes(value);
}

export function isDeckStatus(value: unknown): value is DeckStatus {
  return typeof value === "string" && (DECK_STATUSES as readonly string[]).includes(value);
}

/** The game fields the Linux helpers read. */
export interface LinuxCompatInput {
  platforms?: readonly string[] | null | undefined;
  protonTier?: string | null | undefined;
  deckStatus?: string | null | undefined;
}

/** Playable through Proton: ProtonDB Platinum or Gold, or Steam Deck Verified or Playable. */
export function isProtonPlayable(game: LinuxCompatInput): boolean {
  return (
    game.protonTier === "platinum" ||
    game.protonTier === "gold" ||
    game.deckStatus === "verified" ||
    game.deckStatus === "playable"
  );
}

/**
 * Whether ProtonDB or Steam Deck data that says something about the game has been stored.
 * ProtonDB "pending" (too few reports) and Deck "unknown" (not rated) are placeholders: they
 * carry no information, so a game with only those still counts as unknown.
 */
export function hasCompatData(game: LinuxCompatInput): boolean {
  return (
    (isProtonTier(game.protonTier) && game.protonTier !== "pending") ||
    (isDeckStatus(game.deckStatus) && game.deckStatus !== "unknown")
  );
}

export type LinuxBadgeTone = "good" | "ok" | "bad" | "neutral";

export interface LinuxBadge {
  id: "native" | "proton" | "deck";
  label: string;
  tone: LinuxBadgeTone;
}

const PROTON_LABELS: Record<ProtonTier, string> = {
  platinum: "Proton Platinum",
  gold: "Proton Gold",
  silver: "Proton Silver",
  bronze: "Proton Bronze",
  borked: "Proton Borked",
  pending: "Proton pending",
};

const PROTON_TONES: Record<ProtonTier, LinuxBadgeTone> = {
  platinum: "good",
  gold: "good",
  silver: "ok",
  bronze: "ok",
  borked: "bad",
  pending: "neutral",
};

/** Compatibility badges for a game, in display order. Empty when nothing is known. */
export function getLinuxBadges(game: LinuxCompatInput): LinuxBadge[] {
  const badges: LinuxBadge[] = [];
  if (getLinuxSupport(game.platforms) === "native") {
    badges.push({ id: "native", label: "Native Linux", tone: "good" });
  }
  if (isProtonTier(game.protonTier) && game.protonTier !== "pending") {
    badges.push({
      id: "proton",
      label: PROTON_LABELS[game.protonTier],
      tone: PROTON_TONES[game.protonTier],
    });
  }
  if (game.deckStatus === "verified") {
    badges.push({ id: "deck", label: "Deck Verified", tone: "good" });
  } else if (game.deckStatus === "playable") {
    badges.push({ id: "deck", label: "Deck Playable", tone: "ok" });
  } else if (game.deckStatus === "unsupported") {
    badges.push({ id: "deck", label: "Deck Unsupported", tone: "bad" });
  }
  return badges;
}

/** Whether a game passes the selected Linux filter. */
export function matchesLinuxFilter(game: LinuxCompatInput, mode: LinuxFilterMode): boolean {
  if (mode === "all") return true;
  const support = getLinuxSupport(game.platforms);
  if (mode === "native") return support === "native";
  if (mode === "native-or-proton") {
    return (
      support === "native" ||
      isProtonPlayable(game) ||
      (support === "unknown" && !hasCompatData(game))
    );
  }
  return support !== "no";
}

/** What auto-search does with games that are not playable on Linux. */
export const LINUX_AUTO_SEARCH_POLICIES = ["off", "native", "native-or-proton"] as const;
export type LinuxAutoSearchPolicy = (typeof LINUX_AUTO_SEARCH_POLICIES)[number];

export const LINUX_AUTO_SEARCH_POLICY_LABELS: Record<LinuxAutoSearchPolicy, string> = {
  off: "Search every game",
  native: "Skip games without native Linux support",
  "native-or-proton": "Skip games that are neither native nor Proton-playable",
};

export function isLinuxAutoSearchPolicy(value: unknown): value is LinuxAutoSearchPolicy {
  return (
    typeof value === "string" && (LINUX_AUTO_SEARCH_POLICIES as readonly string[]).includes(value)
  );
}

/**
 * Whether auto-search should skip a game under the policy. Games whose Linux support is unknown
 * (no platform data and no compatibility data) are never skipped: missing metadata is not a "no".
 */
export function shouldSkipForLinux(game: LinuxCompatInput, policy: LinuxAutoSearchPolicy): boolean {
  if (policy === "off") return false;
  return !matchesLinuxFilter(game, policy === "native" ? "native-or-unknown" : "native-or-proton");
}
