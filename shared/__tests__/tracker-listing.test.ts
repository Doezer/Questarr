import { describe, expect, it } from "vitest";
import { parseReleaseMetadata } from "../title-utils.js";
import { parseTrackerListing } from "../tracker-listing.js";

describe("parseTrackerListing", () => {
  it("reads the title and version", () => {
    const name =
      "[DL] Nivalis Nights [P] [RUS + ENG + 9 / ENG] (2026, Adventure) (1.1.0071) [Portable]";
    expect(parseTrackerListing(name)).toMatchObject({
      titles: ["Nivalis Nights"],
      version: "v1.1.0071",
    });
    expect(parseReleaseMetadata(name).version).toBe("v1.1.0071");
  });

  it("keeps every name of a translated title", () => {
    const name = "[DL] Игра / Game: Subtitle [L] [RUS] (2024, RPG) [GOG]";
    expect(parseTrackerListing(name)).toMatchObject({
      titles: ["Игра", "Game: Subtitle"],
      version: null,
    });
  });

  it("keeps a bracketed sequel number in the title", () => {
    const name = "[DL] Hades [II] [P] [ENG] (2025, Action) (1.0) [Portable]";
    expect(parseTrackerListing(name)?.titles).toEqual(["Hades II"]);
  });

  it.each([
    ["(4.2 GB)", null],
    ["(4.2 ГБ) (1.0)", "v1.0"],
    ["(v1 2) (Build 123)", "v1.2"],
    ["(v2) (Build 123)", "v2"],
    ["(v1.0 to v1.2)", "v1.2"],
    ["(1.0 - 1.2)", "v1.2"],
    ["(Build 1000 to 1200)", "Build 1200"],
    ["(Build 1000 - 1200)", "Build 1200"],
    ["(Build 1000 - 1200 MB)", "Build 1000"],
    ["(Build 1200 MB)", null],
  ])("reads the version in %s", (groups, expected) => {
    const name = `[DL] Game [P] [ENG] (2024, RPG) ${groups} [Portable]`;
    expect(parseTrackerListing(name)?.version).toBe(expected);
  });

  it("keeps a spaced version in the release metadata", () => {
    const name = "[DL] Game [P] [ENG] (2024, RPG) (v1 2) (Build 123)";
    expect(parseReleaseMetadata(name).version).toBe("v1.2");
  });

  it.each([
    "Dishonored-CODEX",
    "Elden Ring [v 1.10] [FitGirl Repack]",
    "Nivalis Nights (2026) PC v1 0-RUNE",
    "Game (2026, Adventure)",
    "[DL (2026, Adventure)",
    "[DL] (2026, Adventure)",
    "Game [broken (2024, RPG) (1.0)",
    "Game [P] [broken (2024, RPG) (1.0)",
  ])("ignores %s", (name) => {
    expect(parseTrackerListing(name)).toBeNull();
  });
});
