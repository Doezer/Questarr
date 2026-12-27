import { describe, expect, it } from "vitest";
import { parseReleaseMetadata } from "../title-utils.js";
import { parseTrackerListing } from "../tracker-listing.js";

describe("parseTrackerListing", () => {
  it("reads the title and version", () => {
    const name =
      "[DL] Nivalis Nights [P] [RUS + ENG + 9 / ENG] (2026, Adventure) (1.1.0071) [Portable]";
    expect(parseTrackerListing(name)).toEqual({
      titles: ["Nivalis Nights"],
      version: "v1.1.0071",
    });
    expect(parseReleaseMetadata(name).version).toBe("v1.1.0071");
  });

  it("keeps every name of a translated title", () => {
    expect(parseTrackerListing("[DL] Игра / Game: Subtitle [L] [RUS] (2024, RPG) [GOG]")).toEqual({
      titles: ["Игра", "Game: Subtitle"],
      version: null,
    });
  });

  it.each([
    "Dishonored-CODEX",
    "Elden Ring [v 1.10] [FitGirl Repack]",
    "Nivalis Nights (2026) PC v1 0-RUNE",
    "Game (2026, Adventure)",
    "[DL (2026, Adventure)",
    "[DL] (2026, Adventure)",
  ])("ignores %s", (name) => {
    expect(parseTrackerListing(name)).toBeNull();
  });
});
