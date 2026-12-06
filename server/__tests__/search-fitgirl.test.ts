import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../db.js", () => ({ dialect: "sqlite", pool: {}, db: {} }));
vi.mock("../storage.js", () => ({ storage: { getEnabledIndexers: vi.fn() } }));
vi.mock("../torznab.js", () => ({ torznabClient: { searchMultipleIndexers: vi.fn() } }));
vi.mock("../newznab.js", () => ({ newznabClient: { searchMultipleIndexers: vi.fn() } }));
vi.mock("../typesafe.js", () => ({
  typesafeClient: { isConfigured: vi.fn().mockResolvedValue(false), analyzeRelease: vi.fn() },
}));
const fitgirl = vi.hoisted(() => ({ searchFitGirl: vi.fn() }));
vi.mock("../fitgirl.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../fitgirl.js")>()),
  searchFitGirl: fitgirl.searchFitGirl,
}));

const { searchAllIndexers } = await import("../search.js");
const { storage } = await import("../storage.js");

const repack = {
  title: "Hades [FitGirl Repack]",
  link: "magnet:?xt=urn:btih:ABC",
  pubDate: "2026-12-06T00:00:00Z",
  indexerId: "fitgirl-repacks",
  indexerName: "FitGirl Repacks",
  category: ["4000"],
  guid: "g",
  downloadType: "torrent" as const,
};

describe("search with the FitGirl source", () => {
  beforeEach(() => {
    process.env.FITGIRL_SEARCH = "true";
    vi.mocked(storage.getEnabledIndexers).mockResolvedValue([]);
    fitgirl.searchFitGirl.mockReset();
  });
  afterEach(() => {
    process.env.FITGIRL_SEARCH = "false";
  });

  it("returns FitGirl repacks even when no indexer is configured", async () => {
    fitgirl.searchFitGirl.mockResolvedValue([repack]);
    const result = await searchAllIndexers({ query: "hades" });
    expect(result.items).toEqual([repack]);
    expect(result.errors).toEqual([]);
  });

  it("reports an unreachable site instead of failing the search", async () => {
    fitgirl.searchFitGirl.mockResolvedValue(null);
    const result = await searchAllIndexers({ query: "hades" });
    expect(result.items).toEqual([]);
    expect(result.errors).toEqual(["FitGirl Repacks: could not be reached"]);
  });

  it("stays out of the search when turned off", async () => {
    process.env.FITGIRL_SEARCH = "false";
    const result = await searchAllIndexers({ query: "hades" });
    expect(fitgirl.searchFitGirl).not.toHaveBeenCalled();
    expect(result.errors).toEqual(["No indexers configured"]);
  });

  it("skips FitGirl when the category filter excludes PC games", async () => {
    const result = await searchAllIndexers({ query: "hades", category: ["1000"] });
    expect(fitgirl.searchFitGirl).not.toHaveBeenCalled();
    expect(result.items).toEqual([]);
  });

  it("skips FitGirl for PC subcategory filters", async () => {
    await searchAllIndexers({ query: "hades", category: ["4010"] });
    expect(fitgirl.searchFitGirl).not.toHaveBeenCalled();
  });

  it("keeps FitGirl for the PC games category", async () => {
    fitgirl.searchFitGirl.mockResolvedValue([repack]);
    const result = await searchAllIndexers({ query: "hades", category: ["4050"] });
    expect(result.items).toEqual([repack]);
  });

  it("keeps FitGirl for PC category filters", async () => {
    fitgirl.searchFitGirl.mockResolvedValue([repack]);
    const result = await searchAllIndexers({ query: "hades", category: ["4000"] });
    expect(result.items).toEqual([repack]);
  });
});
