import { describe, it, expect } from "vitest";
import { parseWishlistText } from "@/lib/wishlist-import";

describe("parseWishlistText", () => {
  it("reads one title per line and drops blanks and duplicates", () => {
    expect(parseWishlistText("Hades\n\n  Celeste \r\nHades\n")).toEqual(["Hades", "Celeste"]);
  });

  it("keeps commas in a plain list of titles", () => {
    expect(parseWishlistText("Warhammer 40,000: Darktide\nHello, Neighbor")).toEqual([
      "Warhammer 40,000: Darktide",
      "Hello, Neighbor",
    ]);
  });

  it("takes the first CSV column and skips a header row", () => {
    expect(parseWishlistText('Title,Price\n"Hades, Definitive",20\nCeleste,10')).toEqual([
      "Hades, Definitive",
      "Celeste",
    ]);
  });

  it("unescapes doubled quotes and strips a BOM", () => {
    expect(parseWishlistText('﻿"The ""Best"" Game",1')).toEqual(['The "Best" Game']);
  });

  it("keeps a first line that merely starts like a header word", () => {
    expect(parseWishlistText("Game Dev Tycoon")).toEqual(["Game Dev Tycoon"]);
  });
});
