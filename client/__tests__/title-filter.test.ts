import { describe, it, expect } from "vitest";
import { matchesTitleTerms, parseTitleTerms } from "../src/lib/title-filter";

describe("title filter", () => {
  it("parses comma-separated terms", () => {
    expect(parseTitleTerms(" NSP, xci ,, ")).toEqual(["nsp", "xci"]);
    expect(parseTitleTerms("  ")).toEqual([]);
  });

  it("matches everything without terms", () => {
    expect(matchesTitleTerms("Anything", [])).toBe(true);
  });

  it("matches any term case-insensitively", () => {
    const terms = parseTitleTerms("nsp");
    expect(matchesTitleTerms("Game.Title.SWITCH.NSP-GRP", terms)).toBe(true);
    expect(matchesTitleTerms("Game.Title.SWITCH.XCI-GRP", terms)).toBe(false);
    expect(matchesTitleTerms("Game XCI", parseTitleTerms("nsp, xci"))).toBe(true);
  });
});
