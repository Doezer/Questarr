import { describe, it, expect } from "vitest";
import { toAgeRatingLabels } from "../igdb.js";

describe("toAgeRatingLabels", () => {
  it("maps PEGI and ESRB ratings to labels", () => {
    expect(
      toAgeRatingLabels([
        { category: 2, rating: 5 },
        { category: 1, rating: 11 },
      ])
    ).toEqual(["PEGI 18", "ESRB M"]);
  });

  it("ignores unknown boards and ratings and removes duplicates", () => {
    expect(
      toAgeRatingLabels([
        { category: 3, rating: 1 },
        { category: 2, rating: 99 },
        { category: 2, rating: 3 },
        { category: 2, rating: 3 },
      ])
    ).toEqual(["PEGI 12"]);
  });

  it("returns an empty list when IGDB has no ratings", () => {
    expect(toAgeRatingLabels(undefined)).toEqual([]);
  });
});
