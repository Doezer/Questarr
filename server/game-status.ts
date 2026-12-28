/**
 * IGDB hands back a release date but no "has it shipped yet" flag, and the
 * schema defaults new games to "upcoming". Stamp anything already released so
 * the calendar and library filters classify it correctly from the start.
 */
export const normalizeInitialReleaseStatus = <
  T extends {
    releaseDate?: string | null | undefined;
    releaseStatus?: string | null | undefined;
    igdbId?: number | null | undefined;
    source?: string | null | undefined;
  },
>(
  gameData: T
): T => {
  const releaseDate = gameData.releaseDate?.slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);
  if (releaseDate && /^\d{4}-\d{2}-\d{2}$/.test(releaseDate) && releaseDate <= today) {
    return { ...gameData, releaseStatus: "released" };
  }
  // A manually added game IGDB doesn't know and with no date: nothing will ever flip it from "upcoming", and
  // auto-search skips unreleased games, so treat it as released.
  if (!releaseDate && gameData.igdbId == null && gameData.source === "manual") {
    return { ...gameData, releaseStatus: "released" };
  }
  return gameData;
};
