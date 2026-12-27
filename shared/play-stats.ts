/**
 * Play-time analytics, computed from a user's play sessions.
 *
 * Pure functions with no database or clock access, so the server route and the tests share one
 * implementation. Days, weeks and months are bucketed in the viewer's local time: the caller
 * passes the browser's offset (`Date#getTimezoneOffset`, in minutes, UTC minus local).
 */

import { computeGoalProgress, recentPlayMinutes, type PlayGoalProgress } from "./play-goal.js";

export interface PlaySessionInput {
  gameId: string;
  startedAt: Date;
  /** `null` while the timer is still running; such sessions are left out of the totals. */
  endedAt: Date | null;
  /**
   * Where the session came from. `steam`, `steam_import` and `playnite_import` sessions are estimates built from
   * playtime totals (Steam deltas, or the total Playnite already knew):
   * their minutes count in the totals, but they say nothing about when or how long one sitting
   * lasted, so they stay out of the longest session and the streaks.
   */
  source?: string | null;
}

export interface PlayGameInput {
  id: string;
  title: string;
  genres?: string[] | null;
  platforms?: string[] | null;
  /** IGDB "normally" estimate, in hours. */
  timeToBeatNormally?: number | null;
  /** Personal target day, `YYYY-MM-DD`. */
  finishBy?: string | null;
  status?: string | null;
}

export interface PlayGoalEntry extends PlayGoalProgress {
  gameId: string;
  title: string;
  finishBy: string;
  playedMinutes: number;
  timeToBeatHours: number | null;
}

export interface PlayTimeBucket {
  /** Local calendar date the bucket starts on, `YYYY-MM-DD` (weeks start on Monday). */
  start: string;
  minutes: number;
}

export interface PlayTimeByGame {
  gameId: string;
  title: string;
  minutes: number;
  sessions: number;
  /** Hours IGDB estimates to beat the game, for comparison with `minutes`. */
  timeToBeatHours: number | null;
}

/** Inclusive local-day bounds (`YYYY-MM-DD`) for the range-aware part of the statistics. */
export interface PlayStatsRange {
  from?: string | null;
  to?: string | null;
}

export interface PlayDurationBucket {
  /** Readable label such as `30–60 min`. */
  label: string;
  count: number;
}

export interface PlaySessionDurationStats {
  /** Finished sessions that are not estimates (timer, manual, Playnite). */
  sampleSize: number;
  averageMinutes: number;
  medianMinutes: number;
  buckets: PlayDurationBucket[];
}

export interface PlayHeatmap {
  /** One entry per local day, oldest first, from the window's first day to its last. */
  days: PlayTimeBucket[];
  /** Minutes per weekday, Monday first. */
  perWeekday: number[];
  /** Minutes per local hour of the day the session started (0-23). */
  perHour: number[];
}

export type BurnUpBucketSize = "day" | "week" | "month";

export interface PlayBurnUpPoint {
  /** Local calendar date the bucket starts on, `YYYY-MM-DD` (weeks start on Monday). */
  start: string;
  /** Minutes played in the bucket (only the part inside the range for the first and last one). */
  minutes: number;
  /** Minutes played from the start of the range up to the end of this bucket. */
  cumulativeMinutes: number;
}

export interface PlayBurnUp {
  bucket: BurnUpBucketSize;
  /** Oldest first, one point per bucket including empty ones. Empty when nothing was played. */
  points: PlayBurnUpPoint[];
}

export interface PlayTimeStats {
  /** The local days the range-aware figures cover (`null` = unbounded). */
  range: { from: string | null; to: string | null };
  totalMinutes: number;
  sessionCount: number;
  /** The single longest finished session, if any. */
  longestSession: { gameId: string; title: string; minutes: number } | null;
  /** Consecutive local days with play, counting back from today (or yesterday). */
  currentStreakDays: number;
  longestStreakDays: number;
  topGames: PlayTimeByGame[];
  /** Games with a "finish by" goal that are not completed, soonest target first. */
  goals: PlayGoalEntry[];
  topGenres: { name: string; minutes: number }[];
  topPlatforms: { name: string; minutes: number }[];
  /** Oldest first, one entry per week/month including empty ones. Not narrowed by the range. */
  perWeek: PlayTimeBucket[];
  perMonth: PlayTimeBucket[];
  sessionStats: PlaySessionDurationStats;
  heatmap: PlayHeatmap;
  /** Cumulative play time over the selected range. Hours imported without a date are left out. */
  burnUp: PlayBurnUp;
}

/** Longest window the heatmap draws, in weeks. */
export const HEATMAP_WEEKS = 53;
const DURATION_BUCKETS: { label: string; max: number }[] = [
  { label: "Under 30 min", max: 30 },
  { label: "30–60 min", max: 60 },
  { label: "1–2 h", max: 120 },
  { label: "2–4 h", max: 240 },
  { label: "4 h or more", max: Number.POSITIVE_INFINITY },
];

/** True for a real calendar day written `YYYY-MM-DD`. */
export function isValidDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export const WEEKS_SHOWN = 12;
export const MONTHS_SHOWN = 12;
const TOP_GAMES = 10;
const TOP_TAGS = 6;
/** Ranges up to this many days are drawn per day, up to a year per week, longer ones per month. */
const BURN_UP_DAILY_MAX_DAYS = 31;
const BURN_UP_WEEKLY_MAX_DAYS = 366;

/** Whole minutes between two instants (never negative). */
export function sessionMinutes(startedAt: Date, endedAt: Date): number {
  return Math.max(0, Math.round((endedAt.getTime() - startedAt.getTime()) / MINUTE_MS));
}

/** True when `zone` is an IANA time zone name this runtime understands (e.g. `Europe/Paris`). */
export function isValidTimeZone(zone: string): boolean {
  const known = validZoneCache.get(zone);
  if (known !== undefined) return known;
  let valid: boolean;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    valid = true;
  } catch {
    valid = false;
  }
  // The names come from request parameters: keep the cache bounded.
  if (validZoneCache.size >= 256) validZoneCache.clear();
  validZoneCache.set(zone, valid);
  return valid;
}

const validZoneCache = new Map<string, boolean>();
/**
 * Local time of an instant for the zone used last. Recaps scan the same sessions several times per
 * request, so a small cache saves most of the `Intl` work. It holds one zone and a few MB at most
 * (the zone comes from request parameters), and starts over when either limit is hit.
 */
let localTimeZone = "";
let localTimeCache = new Map<number, number>();
const LOCAL_TIME_CACHE_MAX = 60_000;

/** The viewer's time zone: an IANA name (DST-aware per instant) or a fixed `getTimezoneOffset()`. */
export type PlayStatsZone = string | number;

/**
 * Builds a function that shifts an instant so its UTC fields read as the viewer's local time.
 * An IANA name applies the zone's offset at that very instant, so daylight saving time is right
 * for every session; a number is a fixed `getTimezoneOffset()` kept for older clients.
 */
function localizer(zone: PlayStatsZone): (date: Date) => Date {
  if (typeof zone === "string" && isValidTimeZone(zone)) {
    const format = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    return (date) => {
      if (localTimeZone !== zone) {
        localTimeZone = zone;
        localTimeCache = new Map();
      }
      const cache = localTimeCache;
      const instant = date.getTime();
      const cached = cache.get(instant);
      if (cached !== undefined) return new Date(cached);
      const parts: Record<string, number> = {};
      for (const part of format.formatToParts(date)) {
        if (part.type !== "literal") parts[part.type] = Number(part.value);
      }
      const local = Date.UTC(
        parts.year ?? 1970,
        (parts.month ?? 1) - 1,
        parts.day ?? 1,
        parts.hour ?? 0,
        parts.minute ?? 0,
        parts.second ?? 0
      );
      if (cache.size >= LOCAL_TIME_CACHE_MAX) cache.clear();
      cache.set(instant, local);
      return new Date(local);
    };
  }
  const offset = typeof zone === "number" ? zone : 0;
  return (date) => new Date(date.getTime() - offset * MINUTE_MS);
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Days since the epoch of the (already local-shifted) date's calendar day. */
function dayNumber(local: Date): number {
  return Math.floor(local.getTime() / DAY_MS);
}

/** Local Monday of the week containing the (already local-shifted) date. */
function weekStart(local: Date): number {
  const day = dayNumber(local);
  // 1970-01-01 was a Thursday, so (day + 3) % 7 is 0 for Monday.
  return day - ((day + 3) % 7);
}

function monthStart(local: Date): number {
  return Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) / DAY_MS;
}

function dayToDateString(day: number): string {
  return isoDate(new Date(day * DAY_MS));
}

/** Adds minutes to the bucket keyed by a local day number. A session counts on its start day. */
function addToDays(days: Map<number, number>, local: Date, minutes: number): void {
  const key = dayNumber(local);
  days.set(key, (days.get(key) ?? 0) + minutes);
}

function topEntries(map: Map<string, number>, limit: number): { name: string; minutes: number }[] {
  return [...map.entries()]
    .map(([name, minutes]) => ({ name, minutes }))
    .sort((a, b) => b.minutes - a.minutes || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/** Longest and current runs of consecutive days present in `activeDays`. */
function streaks(activeDays: Set<number>, today: number): { current: number; longest: number } {
  const sorted = [...activeDays].sort((a, b) => a - b);
  let longest = 0;
  let run = 0;
  let previous: number | null = null;
  for (const day of sorted) {
    run = previous !== null && day === previous + 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
    previous = day;
  }
  // A streak is still alive if the last play was today or yesterday.
  let cursor = activeDays.has(today) ? today : today - 1;
  let current = 0;
  while (activeDays.has(cursor)) {
    current++;
    cursor--;
  }
  return { current, longest };
}

function isEstimatedSource(source: string | null | undefined): boolean {
  return source === "steam" || source === "playnite_import" || source === "steam_import";
}

function addTagMinutes(
  totals: Map<string, number>,
  tags: readonly string[] | null | undefined,
  minutes: number
): void {
  for (const tag of tags ?? []) totals.set(tag, (totals.get(tag) ?? 0) + minutes);
}

function buildTopGames(
  rangeGame: ReadonlyMap<string, { minutes: number; sessions: number }>,
  gameById: ReadonlyMap<string, PlayGameInput>
): PlayTimeByGame[] {
  return [...rangeGame.entries()]
    .filter(([, value]) => value.minutes > 0)
    .map(([gameId, value]) => {
      const game = gameById.get(gameId);
      return {
        gameId,
        title: game?.title ?? "Unknown game",
        minutes: value.minutes,
        sessions: value.sessions,
        timeToBeatHours: game?.timeToBeatNormally ?? null,
      };
    })
    .sort((a, b) => b.minutes - a.minutes || a.title.localeCompare(b.title))
    .slice(0, TOP_GAMES);
}

function buildGoals(
  games: readonly PlayGameInput[],
  sessions: readonly PlaySessionInput[],
  perGame: ReadonlyMap<string, { minutes: number; sessions: number }>,
  todayLocal: string,
  now: Date
): PlayGoalEntry[] {
  const goals: PlayGoalEntry[] = [];
  for (const game of games) {
    if (!game.finishBy || game.status === "completed") continue;
    const gameSessions = sessions.filter((s) => s.gameId === game.id);
    const progress = computeGoalProgress({
      finishBy: game.finishBy,
      today: todayLocal,
      gameStatus: game.status ?? "",
      playedMinutes: perGame.get(game.id)?.minutes ?? 0,
      recentMinutes: recentPlayMinutes(gameSessions, now),
      timeToBeatHours: game.timeToBeatNormally,
    });
    goals.push({
      ...progress,
      gameId: game.id,
      title: game.title,
      finishBy: game.finishBy,
      playedMinutes: perGame.get(game.id)?.minutes ?? 0,
      timeToBeatHours: game.timeToBeatNormally ?? null,
    });
  }
  goals.sort((a, b) => a.finishBy.localeCompare(b.finishBy) || a.title.localeCompare(b.title));
  return goals;
}

function buildSessionStats(realDurations: readonly number[]): PlayTimeStats["sessionStats"] {
  const sorted = [...realDurations].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  let median = 0;
  if (sorted.length % 2) median = sorted[middle] ?? 0;
  else if (sorted.length > 0) median = ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
  const buckets = DURATION_BUCKETS.map((b) => ({ label: b.label, count: 0 }));
  for (const minutes of sorted) {
    const index = DURATION_BUCKETS.findIndex((b) => minutes < b.max);
    const bucket = buckets[index];
    if (bucket) bucket.count++;
  }
  return {
    sampleSize: sorted.length,
    averageMinutes:
      sorted.length === 0 ? 0 : Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length),
    medianMinutes: Math.round(median),
    buckets,
  };
}

type GameTally = { minutes: number; sessions: number };

/** The tally for a game, created on first use. */
function gameTally(tallies: Map<string, GameTally>, gameId: string): GameTally {
  let entry = tallies.get(gameId);
  if (!entry) {
    entry = { minutes: 0, sessions: 0 };
    tallies.set(gameId, entry);
  }
  return entry;
}

function longerSession(
  longest: { gameId: string; minutes: number } | null,
  gameId: string,
  minutes: number
) {
  return !longest || minutes > longest.minutes ? { gameId, minutes } : longest;
}

/** The day number of a YYYY-MM-DD date, or null when there is none. */
function isoDayNumber(date: string | null | undefined): number | null {
  return date ? Date.parse(`${date}T00:00:00Z`) / DAY_MS : null;
}

function isDayInRange(day: number, fromDay: number | null, toDay: number | null): boolean {
  return (fromDay === null || day >= fromDay) && (toDay === null || day <= toDay);
}

/** Adds minutes to the weekday and hour-of-day totals (day 0 is a Thursday, hence the offset). */
function addToClock(
  perWeekday: number[],
  perHour: number[],
  day: number,
  hour: number,
  minutes: number
) {
  const weekday = (day + 3) % 7;
  perWeekday[weekday] = (perWeekday[weekday] ?? 0) + minutes;
  perHour[hour] = (perHour[hour] ?? 0) + minutes;
}

/** The last WEEKS_SHOWN weeks, oldest first, ending with the week that starts at `thisWeek`. */
function trailingWeeks(thisWeek: number, weekMinutes: ReadonlyMap<number, number>) {
  const buckets: PlayTimeBucket[] = [];
  for (let i = WEEKS_SHOWN - 1; i >= 0; i--) {
    const start = thisWeek - i * 7;
    buckets.push({ start: dayToDateString(start), minutes: weekMinutes.get(start) ?? 0 });
  }
  return buckets;
}

/** The last MONTHS_SHOWN months, oldest first, ending with the month of `localNow`. */
function trailingMonths(localNow: Date, monthMinutes: ReadonlyMap<number, number>) {
  const buckets: PlayTimeBucket[] = [];
  for (let i = MONTHS_SHOWN - 1; i >= 0; i--) {
    const first = Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth() - i, 1) / DAY_MS;
    buckets.push({ start: dayToDateString(first), minutes: monthMinutes.get(first) ?? 0 });
  }
  return buckets;
}

/** One bucket per day of the heatmap window, which ends at `today` or the range end. */
function heatmapDays(
  today: number,
  fromDay: number | null,
  toDay: number | null,
  dayMinutes: ReadonlyMap<number, number>
) {
  const heatEnd = toDay === null ? today : Math.min(toDay, today);
  const earliest = weekStart(new Date(heatEnd * DAY_MS)) - (HEATMAP_WEEKS - 1) * 7;
  const heatStart = Math.max(fromDay ?? earliest, earliest);
  const days: PlayTimeBucket[] = [];
  for (let d = heatStart; d <= heatEnd; d++) {
    days.push({ start: dayToDateString(d), minutes: dayMinutes.get(d) ?? 0 });
  }
  return days;
}

/** Imported totals have no real date, so they would show up as a false jump on one day. */
function isUndatedImport(source: string | null | undefined): boolean {
  return source === "steam_import" || source === "playnite_import";
}

/**
 * Cumulative minutes over the range, bucketed by day, week or month depending on its length.
 * An open start means "from the first dated session", an open end means "until today".
 */
function buildBurnUp(
  dayMinutes: ReadonlyMap<number, number>,
  today: number,
  fromDay: number | null,
  toDay: number | null
): PlayBurnUp {
  const first = dayMinutes.size > 0 ? Math.min(...dayMinutes.keys()) : null;
  const start = fromDay ?? first;
  const end = Math.min(toDay ?? today, today);
  if (start === null || start > end) return { bucket: "day", points: [] };

  const span = end - start + 1;
  let bucket: BurnUpBucketSize = "month";
  if (span <= BURN_UP_DAILY_MAX_DAYS) bucket = "day";
  else if (span <= BURN_UP_WEEKLY_MAX_DAYS) bucket = "week";

  const startOf = (day: number) => {
    if (bucket === "week") return weekStartOfDay(day);
    return bucket === "month" ? monthStartOfDay(day) : day;
  };
  const totals = new Map<number, number>();
  for (const [day, minutes] of dayMinutes) {
    if (day < start || day > end) continue;
    totals.set(startOf(day), (totals.get(startOf(day)) ?? 0) + minutes);
  }
  const points: PlayBurnUpPoint[] = [];
  let cumulative = 0;
  let cursor = startOf(start);
  const last = startOf(end);
  while (cursor <= last) {
    const minutes = totals.get(cursor) ?? 0;
    cumulative += minutes;
    points.push({ start: dayToDateString(cursor), minutes, cumulativeMinutes: cumulative });
    if (bucket === "day") cursor += 1;
    else if (bucket === "week") cursor += 7;
    else {
      const date = new Date(cursor * DAY_MS);
      cursor = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) / DAY_MS;
    }
  }
  return { bucket, points };
}

function describeLongest(
  longest: { gameId: string; minutes: number } | null,
  gameById: ReadonlyMap<string, PlayGameInput>
) {
  if (!longest) return null;
  return {
    gameId: longest.gameId,
    title: gameById.get(longest.gameId)?.title ?? "Unknown game",
    minutes: longest.minutes,
  };
}

interface PlayAccumulator {
  // `perGame` feeds the finish-by goals and so ignores the range; `rangeGame` feeds "most played".
  perGame: Map<string, GameTally>;
  rangeGame: Map<string, GameTally>;
  perGenre: Map<string, number>;
  perPlatform: Map<string, number>;
  weekMinutes: Map<number, number>;
  monthMinutes: Map<number, number>;
  activeDays: Set<number>;
  dayMinutes: Map<number, number>;
  /** Dated minutes per local day, estimates from Steam syncs included, imported totals not. */
  burnDayMinutes: Map<number, number>;
  perWeekday: number[];
  perHour: number[];
  realDurations: number[];
  totalMinutes: number;
  sessionCount: number;
  longest: { gameId: string; minutes: number } | null;
}

function newAccumulator(): PlayAccumulator {
  return {
    perGame: new Map(),
    rangeGame: new Map(),
    perGenre: new Map(),
    perPlatform: new Map(),
    weekMinutes: new Map(),
    monthMinutes: new Map(),
    activeDays: new Set(),
    dayMinutes: new Map(),
    burnDayMinutes: new Map(),
    perWeekday: new Array<number>(7).fill(0),
    perHour: new Array<number>(24).fill(0),
    realDurations: [],
    totalMinutes: 0,
    sessionCount: 0,
    longest: null,
  };
}

/** Adds one finished session to the running totals. */
function recordSession(
  acc: PlayAccumulator,
  session: PlaySessionInput,
  endedAt: Date,
  local: Date,
  inRange: boolean,
  gameById: ReadonlyMap<string, PlayGameInput>
): void {
  const minutes = sessionMinutes(session.startedAt, endedAt);
  const day = dayNumber(local);
  // Every finished session counts, even one that rounds to zero minutes...
  const entry = gameTally(acc.perGame, session.gameId);
  entry.sessions++;
  const rangeEntry = inRange ? gameTally(acc.rangeGame, session.gameId) : null;
  if (rangeEntry) {
    acc.sessionCount++;
    rangeEntry.sessions++;
  }
  // ...but only real time feeds the time-based statistics.
  const estimated = isEstimatedSource(session.source);
  // A short timer rounds to zero minutes but is still a sitting, so it counts as a sample.
  if (inRange && !estimated) acc.realDurations.push(minutes);
  if (minutes <= 0) return;

  entry.minutes += minutes;
  // Hours played before tracking began belong to no particular week: they count in totals and
  // per-game figures but stay out of the weekly and monthly charts.
  if (session.source !== "steam_import") {
    addToDays(acc.weekMinutes, new Date(weekStart(local) * DAY_MS), minutes);
    addToDays(acc.monthMinutes, new Date(monthStart(local) * DAY_MS), minutes);
  }
  if (!estimated) acc.activeDays.add(day);

  if (!rangeEntry) return;
  acc.totalMinutes += minutes;
  rangeEntry.minutes += minutes;
  if (!estimated) acc.longest = longerSession(acc.longest, session.gameId, minutes);
  if (!isUndatedImport(session.source)) {
    acc.burnDayMinutes.set(day, (acc.burnDayMinutes.get(day) ?? 0) + minutes);
  }
  const game = gameById.get(session.gameId);
  addTagMinutes(acc.perGenre, game?.genres, minutes);
  addTagMinutes(acc.perPlatform, game?.platforms, minutes);
  // Estimates say nothing about when or how long one sitting lasted.
  if (!estimated) {
    acc.dayMinutes.set(day, (acc.dayMinutes.get(day) ?? 0) + minutes);
    addToClock(acc.perWeekday, acc.perHour, day, local.getUTCHours(), minutes);
  }
}

export function computePlayStats(
  sessions: readonly PlaySessionInput[],
  games: readonly PlayGameInput[],
  now: Date,
  zone: PlayStatsZone = 0,
  range: PlayStatsRange = {}
): PlayTimeStats {
  const toLocal = localizer(zone);
  const gameById = new Map(games.map((g) => [g.id, g]));
  const acc = newAccumulator();
  const fromDay = isoDayNumber(range.from);
  const toDay = isoDayNumber(range.to);
  for (const session of sessions) {
    if (!session.endedAt) continue;
    const local = toLocal(session.startedAt);
    const inRange = isDayInRange(dayNumber(local), fromDay, toDay);
    recordSession(acc, session, session.endedAt, local, inRange, gameById);
  }
  const {
    perGame,
    rangeGame,
    perGenre,
    perPlatform,
    weekMinutes,
    monthMinutes,
    activeDays,
    dayMinutes,
    perWeekday,
    perHour,
    realDurations,
    totalMinutes,
    sessionCount,
    longest,
  } = acc;

  const localNow = toLocal(now);
  const thisWeek = weekStart(localNow);
  const perWeek = trailingWeeks(thisWeek, weekMinutes);
  const perMonth = trailingMonths(localNow, monthMinutes);

  const topGames = buildTopGames(rangeGame, gameById);

  const todayLocal = isoDate(localNow);
  const goals = buildGoals(games, sessions, perGame, todayLocal, now);

  const { current, longest: longestStreak } = streaks(activeDays, dayNumber(localNow));

  const heatDays = heatmapDays(dayNumber(localNow), fromDay, toDay, dayMinutes);

  const sessionStats = buildSessionStats(realDurations);

  return {
    range: { from: range.from ?? null, to: range.to ?? null },
    totalMinutes,
    sessionCount,
    longestSession: describeLongest(longest, gameById),
    currentStreakDays: current,
    longestStreakDays: longestStreak,
    topGames,
    goals,
    topGenres: topEntries(perGenre, TOP_TAGS),
    topPlatforms: topEntries(perPlatform, TOP_TAGS),
    perWeek,
    perMonth,
    sessionStats,
    heatmap: { days: heatDays, perWeekday, perHour },
    burnUp: buildBurnUp(acc.burnDayMinutes, dayNumber(localNow), fromDay, toDay),
  };
}

/**
 * The finished sessions that started inside `range`, in the viewer's time zone, for the export.
 * A running timer has no end yet and is left out.
 */
export function sessionsInRange<T extends PlaySessionInput>(
  sessions: readonly T[],
  zone: PlayStatsZone,
  range: PlayStatsRange
): T[] {
  const toLocal = localizer(zone);
  const fromDay = isoDayNumber(range.from);
  const toDay = isoDayNumber(range.to);
  return sessions.filter((session) => {
    if (!session.endedAt) return false;
    const day = dayNumber(toLocal(session.startedAt));
    return (fromDay === null || day >= fromDay) && (toDay === null || day <= toDay);
  });
}

/** Maps an instant to its local calendar day number (days since the epoch) in the viewer's zone. */
export function localDayNumber(zone: PlayStatsZone): (date: Date) => number {
  const toLocal = localizer(zone);
  return (date) => dayNumber(toLocal(date));
}

/** `YYYY-MM-DD` of a local day number. */
export function formatDayNumber(day: number): string {
  return dayToDateString(day);
}

/** Local Monday (day number) of the week containing the local day number. */
export function weekStartOfDay(day: number): number {
  return day - ((day + 3) % 7);
}

/** First day (day number) of the month containing the local day number. */
export function monthStartOfDay(day: number): number {
  const date = new Date(day * DAY_MS);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / DAY_MS;
}
