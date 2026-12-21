import { describe, expect, it } from "vitest";
import {
  computeWrapped,
  defaultWrappedYear,
  pickPlayerType,
  yearBounds,
  type WrappedGameInput,
} from "../wrapped.js";

const at = (iso: string) => new Date(iso);
const session = (gameId: string, start: string, minutes: number) => ({
  gameId,
  startedAt: at(start),
  endedAt: new Date(at(start).getTime() + minutes * 60_000),
});

const games: WrappedGameInput[] = [
  {
    id: "a",
    title: "Alpha",
    genres: ["RPG"],
    platforms: ["PC"],
    addedAt: at("2026-02-01T10:00:00Z"),
    completedAt: at("2026-03-10T10:00:00Z"),
    userRating: 9,
  },
  {
    id: "b",
    title: "Beta",
    genres: ["Indie"],
    platforms: ["PC"],
    addedAt: at("2025-05-01T10:00:00Z"),
  },
  { id: "h", title: "Hidden", hidden: true, genres: ["RPG"], addedAt: at("2026-04-01T10:00:00Z") },
];

const base = {
  year: 2026,
  now: at("2027-01-02T12:00:00Z"),
  zone: "UTC",
  achievements: [],
  statusEvents: [],
  games,
};

describe("computeWrapped", () => {
  it("only counts the requested year", () => {
    const w = computeWrapped({
      ...base,
      sessions: [
        session("a", "2026-03-05T20:00:00Z", 120),
        session("a", "2026-03-06T20:00:00Z", 60),
        session("b", "2025-12-31T20:00:00Z", 500),
        session("b", "2027-01-01T20:00:00Z", 500),
      ],
    });
    expect(w.play.totalMinutes).toBe(180);
    expect(w.play.sessionCount).toBe(2);
    expect(w.play.activeDays).toBe(2);
    expect(w.play.busiestMonth).toEqual({ month: 3, minutes: 180 });
    expect(w.play.perMonth[2]).toBe(180);
    expect(w.play.topGames.map((g) => g.title)).toEqual(["Alpha"]);
    expect(w.play.favoriteHour).toBe(20);
  });

  it("counts library activity in the year", () => {
    const w = computeWrapped({ ...base, sessions: [] });
    expect(w.library.added).toBe(2);
    expect(w.library.completed).toBe(1);
    expect(w.library.topRated.map((g) => g.title)).toEqual(["Alpha"]);
    expect(w.hasData).toBe(true);
  });

  it("never names hidden games but keeps them in totals", () => {
    const w = computeWrapped({ ...base, sessions: [session("h", "2026-05-01T10:00:00Z", 90)] });
    expect(w.play.totalMinutes).toBe(90);
    expect(w.play.topGames).toEqual([]);
    expect(w.play.longestSession).toBeNull();
  });

  it("reports no data for an empty year", () => {
    const w = computeWrapped({ ...base, year: 2024, sessions: [], games: [] });
    expect(w.hasData).toBe(false);
    expect(w.play.busiestMonth).toBeNull();
    expect(w.play.favoriteHour).toBeNull();
  });

  it("uses the viewer's time zone for the month", () => {
    const w = computeWrapped({
      ...base,
      zone: "Pacific/Auckland",
      sessions: [session("a", "2026-02-28T23:00:00Z", 60)],
    });
    expect(w.play.perMonth[2]).toBe(60);
  });
});

describe("pickPlayerType", () => {
  const none = {
    longestStreakDays: 0,
    longestSessionMinutes: 0,
    completed: 0,
    added: 0,
    genreCount: 0,
  };
  it("picks by priority", () => {
    expect(pickPlayerType({ ...none, longestStreakDays: 14, completed: 9 })).toBe("Daily Grinder");
    expect(pickPlayerType({ ...none, longestSessionMinutes: 300 })).toBe("Marathoner");
    expect(pickPlayerType({ ...none, completed: 5 })).toBe("Finisher");
    expect(pickPlayerType({ ...none, added: 30, completed: 2 })).toBe("Backlog Collector");
    expect(pickPlayerType({ ...none, genreCount: 6 })).toBe("Explorer");
    expect(pickPlayerType(none)).toBe("Steady Player");
  });
});

describe("yearBounds", () => {
  it("spans the calendar year", () => {
    expect(yearBounds(2026)).toEqual({ from: "2026-01-01", to: "2026-12-31" });
  });
});

describe("year scoping", () => {
  it("does not let an earlier year's streak leak in", () => {
    const run = Array.from({ length: 14 }, (_, i) =>
      session("a", `2025-03-${String(i + 1).padStart(2, "0")}T10:00:00Z`, 30)
    );
    const w = computeWrapped({
      ...base,
      sessions: [...run, session("a", "2026-03-01T10:00:00Z", 30)],
    });
    expect(w.play.longestStreakDays).toBe(1);
    expect(w.playerType).not.toBe("Daily Grinder");
  });

  it("keeps a completion after the game was replayed (completedAt cleared)", () => {
    const replayed: WrappedGameInput[] = [{ id: "r", title: "Replayed", completedAt: null }];
    const w = computeWrapped({
      ...base,
      games: replayed,
      sessions: [],
      statusEvents: [
        { gameId: "r", status: "completed", createdAt: at("2026-05-01T10:00:00Z") },
        { gameId: "r", status: "playing", createdAt: at("2026-12-01T10:00:00Z") },
      ],
    });
    expect(w.library.completed).toBe(1);
    expect(w.library.completedGames.map((g) => g.title)).toEqual(["Replayed"]);
  });

  it("counts a replayed completed game in the rated list", () => {
    const rated: WrappedGameInput[] = [
      {
        id: "r",
        title: "Replayed",
        completedAt: null,
        userRating: 9,
        addedAt: at("2024-01-01T00:00:00Z"),
      },
    ];
    const w = computeWrapped({
      ...base,
      games: rated,
      sessions: [],
      statusEvents: [{ gameId: "r", status: "completed", createdAt: at("2026-05-01T10:00:00Z") }],
    });
    expect(w.library.ratedCount).toBe(1);
  });
});

describe("privacy and defaults", () => {
  it("ranks public games before the top-10 cut", () => {
    const many: WrappedGameInput[] = [
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `p${i}`,
        title: `Private ${i}`,
        hidden: true,
      })),
      { id: "pub", title: "Public", genres: ["RPG"] },
    ];
    const w = computeWrapped({
      ...base,
      games: many,
      sessions: [
        ...Array.from({ length: 10 }, (_, i) => session(`p${i}`, "2026-05-01T10:00:00Z", 100 + i)),
        session("pub", "2026-05-02T10:00:00Z", 10),
      ],
    });
    expect(w.play.topGames.map((g) => g.title)).toEqual(["Public"]);
    expect(w.play.topGenres.map((g) => g.name)).toEqual(["RPG"]);
  });

  it("counts achievement-only years and distinct games", () => {
    const w = computeWrapped({
      ...base,
      games: [],
      sessions: [],
      achievements: [
        { gameId: "a", lastUnlockedAt: at("2026-06-01T10:00:00Z") },
        { gameId: "a", lastUnlockedAt: at("2026-07-01T10:00:00Z") },
      ],
    });
    expect(w.hasData).toBe(true);
    expect(w.achievements.gamesWithUnlocks).toBe(1);
  });

  it("defaults to the previous year during January, in the viewer's zone", () => {
    expect(defaultWrappedYear(at("2027-01-15T12:00:00Z"), "UTC")).toBe(2026);
    expect(defaultWrappedYear(at("2026-12-31T23:30:00Z"), "UTC")).toBe(2026);
    expect(defaultWrappedYear(at("2026-12-31T23:30:00Z"), "Pacific/Auckland")).toBe(2026);
    expect(defaultWrappedYear(at("2026-06-15T12:00:00Z"), "UTC")).toBe(2026);
  });
});
