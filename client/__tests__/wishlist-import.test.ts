import { describe, it, expect } from "vitest";
import { parseWishlistCsv, parseWishlistText } from "@/lib/wishlist-import";

describe("parseWishlistText", () => {
  it("reads one title per line and drops blanks and duplicates", () => {
    expect(parseWishlistText("Hades\n\n  Celeste \r\nHades\n")).toEqual(["Hades", "Celeste"]);
  });

  it("keeps commas and header-like first words in plain titles", () => {
    expect(
      parseWishlistText("Warhammer 40,000: Darktide\nGame, the Story\nHello, Neighbor")
    ).toEqual(["Warhammer 40,000: Darktide", "Game, the Story", "Hello, Neighbor"]);
  });

  it("strips a BOM", () => {
    expect(parseWishlistText("\uFEFFHades")).toEqual(["Hades"]);
  });
});

describe("parseWishlistCsv", () => {
  it("takes the first column and skips a header row", () => {
    expect(parseWishlistCsv('Title,Price\n"Hades, Definitive",20\nCeleste,10')).toEqual([
      "Hades, Definitive",
      "Celeste",
    ]);
  });

  it("unescapes doubled quotes", () => {
    expect(parseWishlistCsv('"The ""Best"" Game",1')).toEqual(['The "Best" Game']);
  });
});
