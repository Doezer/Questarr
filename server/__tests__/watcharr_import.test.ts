import { describe, it, expect } from "vitest";
import { parseWatcharrExport } from "../../shared/watcharr-import.js";

describe("parseWatcharrExport", () => {
  it("keeps games, maps statuses and ratings, skips other media", () => {
    const { games, skipped } = parseWatcharrExport([
      { status: "FINISHED", rating: 9.25, game: { title: "Hades", igdbId: 113112 } },
      { status: "PLANNED", content: { type: "game", title: "Celeste" } },
      { status: "DROPPED", rating: 0, game: { name: "Foo", igdbId: "42" } },
      { status: "WATCHING", content: { type: "movie", title: "Heat" } },
      { status: "HOLD", game: { title: "Bar" } },
    ]);
    expect(skipped).toBe(1);
    expect(games).toEqual([
      { title: "Hades", igdbId: 113112, status: "completed", rating: 9.5 },
      { title: "Celeste", igdbId: undefined, status: "wanted", rating: undefined },
      { title: "Foo", igdbId: 42, status: "shelved", rating: undefined },
      { title: "Bar", igdbId: undefined, status: "shelved", rating: undefined },
    ]);
  });

  it("clamps a tiny positive rating to 0.5", () => {
    const { games } = parseWatcharrExport([
      { status: "FINISHED", rating: 0.2, game: { name: "Z" } },
    ]);
    expect(games[0]?.rating).toBe(0.5);
  });

  it("rejects a file that is not a list", () => {
    expect(() => parseWatcharrExport({ a: 1 })).toThrow(/Watcharr export/);
  });
});
