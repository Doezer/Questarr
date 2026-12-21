/**
 * "Your year in gaming": the yearly recap behind the Wrapped page.
 *
 * Pure functions with no database or clock access. The play-time figures come from
 * `computePlayStats` with the calendar year as range, so they follow the same rules as the Stats
 * page (estimated Steam sessions count in totals but not in hour-of-day or longest-session facts).
 * Hidden and adult games are counted in totals but never named, so a recap is safe to screenshot.
 */

import {
  computePlayStats,
  formatDayNumber,
  localDayNumber,
  sessionMinutes,
  sessionsInRange,
  type PlayGameInput,
  type PlaySessionInput,
  type PlayStatsZone,
} from "./play-stats.js";

export interface WrappedGameInput extends PlayGameInput {
  coverUrl?: string | null;
  addedAt?: Date | null;
  completedAt?: Date | null;
  userRating?: number | null;
  hidden?: boolean | null;
  isAdultContent?: boolean | null;
  isAgeRestricted?: boolean | null;
}

export interface WrappedAchievementInput {
  lastUnlockedAt?: Date | null;
  rarestName?: string | null;
  rarestPercent?: number | null;
  gameId: string;
}

export interface WrappedInput {
  year: number;
  now: Date;
  zone: PlayStatsZone;
  sessions: readonly PlaySessionInput[];
  games: readonly WrappedGameInput[];
  achievements: readonly WrappedAchievementInput[];
  /** The user's status history, used to keep completions of games that were replayed since. */
  statusEvents: readonly { gameId: string; status: string; createdAt: Date }[];
}

export const WRAPPED_PLAYER_TYPES = [
  "Daily Grinder",
  "Marathoner",
  "Finisher",
  "Backlog Collector",
  "Explorer",
  "Steady Player",
] as const;
export type WrappedPlayerType = (typeof WRAPPED_PLAYER_TYPES)[number];

export interface WrappedGame {
  id: string;
  title: string;
  coverUrl: string | null;
  minutes?: number;
  userRating?: number | null;
}

export interface Wrapped {
  year: number;
  /** False when there is nothing to recap (no play, no library activity). */
  hasData: boolean;
  play: {
    totalMinutes: number;
    sessionCount: number;
    activeDays: number;
    longestSession: { title: string; minutes: number } | null;
    longestStreakDays: number;
    topGames: WrappedGame[];
    topGenres: { name: string; minutes: number }[];
    topPlatforms: { name: string; minutes: number }[];
    /** Minutes per month, January first. */
    perMonth: number[];
    busiestMonth: { month: number; minutes: number } | null;
    /** Local hour (0-23) with the most real (non-estimated) play, or null without data. */
    favoriteHour: number | null;
  };
  library: {
    added: number;
    completed: number;
    completedGames: WrappedGame[];
    ratedCount: number;
    topRated: WrappedGame[];
  };
  achievements: {
    gamesWithUnlocks: number;
    rarest: { name: string; percent: number } | null;
  };
  playerType: WrappedPlayerType;
}

const TOP_GAMES = 5;
const TOP_LIST = 5;

/** The year to recap by default: the previous one during January, the current one otherwise. */
export function defaultWrappedYear(now: Date, zone: PlayStatsZone): number {
  const [year, month] = formatDayNumber(localDayNumber(zone)(now))
    .split("-")
    .map((part) => Number.parseInt(part, 10)) as [number, number];
  return month === 1 ? year - 1 : year;
}

/** First and last local day of `year`. */
export function yearBounds(year: number): { from: string; to: string } {
  return { from: `${year}-01-01`, to: `${year}-12-31` };
}

function isPrivateGame(game: WrappedGameInput | undefined): boolean {
  return !game || Boolean(game.hidden || game.isAdultContent || game.isAgeRestricted);
}

function toWrappedGame(game: WrappedGameInput, extra: Partial<WrappedGame> = {}): WrappedGame {
  return { id: game.id, title: game.title, coverUrl: game.coverUrl ?? null, ...extra };
}

export function pickPlayerType(facts: {
  longestStreakDays: number;
  longestSessionMinutes: number;
  completed: number;
  added: number;
  genreCount: number;
}): WrappedPlayerType {
  if (facts.longestStreakDays >= 14) return "Daily Grinder";
  if (facts.longestSessionMinutes >= 240) return "Marathoner";
  if (facts.completed >= 5) return "Finisher";
  if (facts.added >= 20 && facts.completed * 4 < facts.added) return "Backlog Collector";
  if (facts.genreCount >= 5) return "Explorer";
  return "Steady Player";
}

function monthlyMinutes(
  sessions: readonly PlaySessionInput[],
  zone: PlayStatsZone,
  year: number
): number[] {
  const perMonth = new Array<number>(12).fill(0);
  const toDay = localDayNumber(zone);
  for (const s of sessionsInRange(sessions, zone, yearBounds(year))) {
    const month = Number.parseInt(formatDayNumber(toDay(s.startedAt)).slice(5, 7), 10) - 1;
    perMonth[month] = (perMonth[month] ?? 0) + sessionMinutes(s.startedAt, s.endedAt as Date);
  }
  return perMonth;
}

function inYear(date: Date | null | undefined, year: number, zone: PlayStatsZone): boolean {
  if (!date) return false;
  return formatDayNumber(localDayNumber(zone)(date)).startsWith(`${year}-`);
}

function favoriteHourOf(perHour: readonly number[]): number | null {
  let best = -1;
  let hour: number | null = null;
  perHour.forEach((minutes, h) => {
    if (minutes > best && minutes > 0) {
      best = minutes;
      hour = h;
    }
  });
  return hour;
}

export function computeWrapped(input: WrappedInput): Wrapped {
  const { year, now, zone, sessions: allSessions, games, achievements, statusEvents } = input;
  const gameById = new Map(games.map((g) => [g.id, g]));
  // Streaks and totals only look at the recapped year, so earlier history cannot leak in.
  const sessions = sessionsInRange(allSessions, zone, yearBounds(year));
  const stats = computePlayStats(sessions, games, now, zone, yearBounds(year));
  // Names, genres and platforms come from public games only, ranked before the top-10 cut, so a
  // private game can neither show up nor push a public one off the list.
  const publicGames = games.filter((g) => !isPrivateGame(g));
  const publicIds = new Set(publicGames.map((g) => g.id));
  const publicStats = computePlayStats(
    sessions.filter((s) => publicIds.has(s.gameId)),
    publicGames,
    now,
    zone,
    yearBounds(year)
  );

  const topGames = publicStats.topGames
    .slice(0, TOP_GAMES)
    .map((g) => toWrappedGame(gameById.get(g.gameId) as WrappedGameInput, { minutes: g.minutes }));

  const longest = stats.longestSession;
  const longestGame = longest ? gameById.get(longest.gameId) : undefined;

  const perMonth = monthlyMinutes(sessions, zone, year);
  const maxMonth = Math.max(...perMonth);
  const busiestMonth =
    maxMonth > 0 ? { month: perMonth.indexOf(maxMonth) + 1, minutes: maxMonth } : null;

  const addedGames = games.filter((g) => inYear(g.addedAt, year, zone));
  // A game replayed after finishing has its `completedAt` cleared, so the status history counts too.
  const yearCompletionAt = new Map<string, Date>();
  for (const e of statusEvents) {
    if (e.status !== "completed" || !inYear(e.createdAt, year, zone)) continue;
    const prev = yearCompletionAt.get(e.gameId);
    if (!prev || e.createdAt > prev) yearCompletionAt.set(e.gameId, e.createdAt);
  }
  const completionDate = (g: WrappedGameInput): Date | null =>
    (inYear(g.completedAt, year, zone) ? g.completedAt : null) ??
    yearCompletionAt.get(g.id) ??
    g.completedAt ??
    null;
  const completedGames = games
    .filter((g) => yearCompletionAt.has(g.id) || inYear(g.completedAt, year, zone))
    .sort((a, b) => (completionDate(a)?.getTime() ?? 0) - (completionDate(b)?.getTime() ?? 0));
  const rated = games.filter(
    (g) =>
      (g.userRating ?? 0) > 0 &&
      (yearCompletionAt.has(g.id) ||
        inYear(g.completedAt, year, zone) ||
        inYear(g.addedAt, year, zone))
  );
  const topRated = rated
    .filter((g) => !isPrivateGame(g))
    .sort((a, b) => (b.userRating ?? 0) - (a.userRating ?? 0))
    .slice(0, 3)
    .map((g) => toWrappedGame(g, { userRating: g.userRating ?? null }));

  const unlocked = achievements.filter((a) => inYear(a.lastUnlockedAt, year, zone));
  const rarest = unlocked
    .filter(
      (a) => a.rarestName && a.rarestPercent != null && !isPrivateGame(gameById.get(a.gameId))
    )
    .sort((a, b) => (a.rarestPercent as number) - (b.rarestPercent as number))[0];

  const genreCount = publicStats.topGenres.length;
  const toDay = localDayNumber(zone);
  const activeDays = new Set(
    sessionsInRange(sessions, zone, yearBounds(year)).map((s) => toDay(s.startedAt))
  ).size;

  const hasData =
    stats.totalMinutes > 0 ||
    addedGames.length > 0 ||
    completedGames.length > 0 ||
    unlocked.length > 0;

  return {
    year,
    hasData,
    play: {
      totalMinutes: stats.totalMinutes,
      sessionCount: stats.sessionCount,
      activeDays,
      longestSession:
        longest && !isPrivateGame(longestGame)
          ? { title: longest.title, minutes: longest.minutes }
          : null,
      longestStreakDays: stats.longestStreakDays,
      topGames,
      topGenres: publicStats.topGenres,
      topPlatforms: publicStats.topPlatforms,
      perMonth,
      busiestMonth,
      favoriteHour: favoriteHourOf(stats.heatmap.perHour),
    },
    library: {
      added: addedGames.length,
      completed: completedGames.length,
      completedGames: completedGames
        .filter((g) => !isPrivateGame(g))
        .slice(0, TOP_LIST)
        .map((g) => toWrappedGame(g)),
      ratedCount: rated.length,
      topRated,
    },
    achievements: {
      gamesWithUnlocks: new Set(unlocked.map((a) => a.gameId)).size,
      rarest: rarest
        ? { name: rarest.rarestName as string, percent: rarest.rarestPercent as number }
        : null,
    },
    playerType: pickPlayerType({
      longestStreakDays: stats.longestStreakDays,
      longestSessionMinutes: longest?.minutes ?? 0,
      completed: completedGames.length,
      added: addedGames.length,
      genreCount,
    }),
  };
}
