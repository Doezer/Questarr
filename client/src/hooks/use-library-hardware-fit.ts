import { useMemo } from "react";
import { useHardwareProfiles } from "@/components/HardwareCheck";
import {
  HARDWARE_SORT_OPTION,
  LIBRARY_SORT_OPTIONS,
  type LibrarySortOption,
} from "@/lib/game-sort";
import { hardwareRanks, pickProfile, type HardwareFilterMode } from "@/lib/hardware-fit";
import type { Game } from "@shared/schema";

/**
 * The hardware side of the library's filter and sort. Without a profile there is nothing to
 * compare with, so a remembered filter or sort is inert.
 */
export function useLibraryHardwareFit(
  games: Game[],
  selectedProfileId: string | null,
  filter: HardwareFilterMode,
  sortBy: LibrarySortOption
) {
  const { data } = useHardwareProfiles();
  const profiles = useMemo(() => (Array.isArray(data) ? data : []), [data]);
  const profile = pickProfile(profiles, selectedProfileId);
  const ranks = useMemo(() => (profile ? hardwareRanks(games, profile) : null), [games, profile]);
  const activeFilter: HardwareFilterMode = ranks ? filter : "all";
  const effectiveSort: LibrarySortOption =
    sortBy === "hardware-fit" && !ranks ? "added-desc" : sortBy;
  const sortOptions = profile
    ? [...LIBRARY_SORT_OPTIONS, HARDWARE_SORT_OPTION]
    : LIBRARY_SORT_OPTIONS;

  return { profiles, profile, ranks, activeFilter, effectiveSort, sortOptions };
}
