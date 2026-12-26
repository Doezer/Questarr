import { describe, it, expect } from "vitest";
import { normalizeInitialReleaseStatus } from "../game-status.js";

describe("normalizeInitialReleaseStatus for manual games", () => {
  it("releases an undated game with no IGDB id", () => {
    expect(normalizeInitialReleaseStatus({ igdbId: null, releaseDate: null }).releaseStatus).toBe(
      "released"
    );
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
