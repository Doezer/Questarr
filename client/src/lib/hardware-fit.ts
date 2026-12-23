/**
 * How well each library game fits one hardware profile, for the library filter and sort.
 * Uses the same comparison as the cover badges and the game details page.
 */
import { checkHardware, type HardwareVerdict } from "@shared/hardware-check";
import database from "@shared/data/hardware-db.json";
import type { Game, HardwareProfile } from "@shared/schema";

export const HARDWARE_FILTER_MODES = ["all", "runs", "recommended"] as const;
export type HardwareFilterMode = (typeof HARDWARE_FILTER_MODES)[number];

export const HARDWARE_FILTER_LABELS: Record<HardwareFilterMode, string> = {
  all: "All games",
  runs: "Should run",
  recommended: "Meets recommended",
};

export function isHardwareFilterMode(value: unknown): value is HardwareFilterMode {
  return (HARDWARE_FILTER_MODES as readonly unknown[]).includes(value);
}

/** Lower is a better fit. "Can't tell" sits above the games known not to run. */
const RANKS: Record<HardwareVerdict, number> = {
  meets_recommended: 0,
  deck_verified: 0,
  meets_minimum: 1,
  deck_playable: 1,
  unknown: 2,
  insufficient_disk: 3,
  below_minimum: 4,
  deck_unsupported: 4,
};

/** The profile picked in the library, else the one marked for it, else the first. */
export function pickProfile(
  profiles: HardwareProfile[],
  selectedId?: string | null
): HardwareProfile | undefined {
  return (
    profiles.find((p) => p.id === selectedId) ??
    profiles.find((p) => p.isDefaultFilter) ??
    profiles[0]
  );
}

/** Rank per game id. A game with nothing to compare ranks the same as "Can't tell". */
export function hardwareRanks(games: Game[], profile: HardwareProfile): Map<string, number> {
  return new Map(
    games.map((game) => {
      const verdict = checkHardware(game, profile, database)?.verdict ?? "unknown";
      return [game.id, RANKS[verdict]];
    })
  );
}

export function matchesHardwareFilter(rank: number | undefined, mode: HardwareFilterMode): boolean {
  if (mode === "all") return true;
  if (rank === undefined) return false;
  return mode === "recommended" ? rank === RANKS.meets_recommended : rank <= RANKS.meets_minimum;
}
