import { describe, it, expect } from "vitest";
import { normalizeInitialReleaseStatus } from "../game-status.js";

describe("normalizeInitialReleaseStatus for manual games", () => {
  it("releases an undated manual game with no IGDB id", () => {
    expect(
      normalizeInitialReleaseStatus({ igdbId: null, releaseDate: null, source: "manual" })
        .releaseStatus
    ).toBe("released");
  });
  it("leaves an undated non-manual game without an IGDB id as supplied", () => {
    expect(
      normalizeInitialReleaseStatus({
        igdbId: null,
        releaseDate: null,
        source: "api",
        releaseStatus: "upcoming",
      }).releaseStatus
    ).toBe("upcoming");
  });
  it("keeps an undated IGDB game upcoming", () => {
    expect(
      normalizeInitialReleaseStatus({ igdbId: 5, releaseDate: null }).releaseStatus
    ).toBeUndefined();
  });
  it("keeps a manual game with a future date upcoming", () => {
    expect(
      normalizeInitialReleaseStatus({ igdbId: null, releaseDate: "2999-01-01" }).releaseStatus
    ).toBeUndefined();
  });
});
