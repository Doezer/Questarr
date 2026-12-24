import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Indexer } from "@shared/schema";

vi.mock("../db.js", () => ({ dialect: "sqlite", pool: {}, db: {} }));
vi.mock("../storage.js", () => ({ storage: { getEnabledIndexers: vi.fn() } }));
vi.mock("../torznab.js", () => ({ torznabClient: { searchMultipleIndexers: vi.fn() } }));
vi.mock("../newznab.js", () => ({ newznabClient: { searchMultipleIndexers: vi.fn() } }));
vi.mock("../fitgirl.js", () => ({
  isFitGirlSearchEnabled: () => false,
  searchFitGirl: vi.fn(),
}));
vi.mock("../hydra.js", () => ({
  hydraClient: { searchMultiple: vi.fn() },
  catalogMatchesCategories: (category?: string[]) =>
    !category?.length || category.some((c) => c === "4000" || c === "4050"),
}));
vi.mock("../typesafe.js", () => ({
  typesafeClient: { isConfigured: vi.fn().mockResolvedValue(false), analyzeRelease: vi.fn() },
}));

const { searchAllIndexers } = await import("../search.js");
const { storage } = await import("../storage.js");
const { torznabClient } = await import("../torznab.js");
const { hydraClient } = await import("../hydra.js");

const hydraIndexer = {
  id: "hydra-1",
  name: "My catalog",
  url: "https://catalog.example/source.json",
  apiKey: "",
  protocol: "hydra",
  enabled: true,
  priority: 1,
  categories: [],
  rssEnabled: false,
  autoSearchEnabled: true,
  allowInsecureLan: false,
  timeoutSeconds: null,
  createdAt: new Date(),
  updatedAt: new Date(),
} as Indexer;

const item = {
  title: "Hades",
  link: "magnet:?xt=urn:btih:6E2118E42A50A6C07E841675BB3B4BE913969EE5",
  pubDate: "2026-01-02T00:00:00.000Z",
  indexerId: "hydra-1",
  indexerName: "My catalog",
  category: ["4000"],
  guid: "hydra:hydra-1:abc",
  downloadType: "torrent" as const,
};

describe("searchAllIndexers with a Hydra catalog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(hydraClient.searchMultiple).mockResolvedValue({
      items: [item],
      total: 1,
      errors: [],
    });
  });

  it("searches the catalog and never hands it to the Torznab client", async () => {
    vi.mocked(storage.getEnabledIndexers).mockResolvedValue([hydraIndexer]);
    const result = await searchAllIndexers({ query: "hades" });
    expect(result.items).toEqual([item]);
    expect(result.total).toBe(1);
    expect(hydraClient.searchMultiple).toHaveBeenCalledWith(
      [hydraIndexer],
      expect.objectContaining({ query: "hades" }),
      undefined
    );
    expect(torznabClient.searchMultipleIndexers).not.toHaveBeenCalled();
  });

  it("skips the catalog when the search asks for console categories only", async () => {
    vi.mocked(storage.getEnabledIndexers).mockResolvedValue([hydraIndexer]);
    const result = await searchAllIndexers({ query: "hades", category: ["1000"] });
    expect(result.items).toEqual([]);
    expect(hydraClient.searchMultiple).not.toHaveBeenCalled();
  });

  it("reports a failing catalog as an error", async () => {
    vi.mocked(storage.getEnabledIndexers).mockResolvedValue([hydraIndexer]);
    vi.mocked(hydraClient.searchMultiple).mockResolvedValue({
      items: [],
      total: 0,
      errors: ["My catalog: HTTP 404"],
    });
    const result = await searchAllIndexers({ query: "hades" });
    expect(result.errors).toEqual(["My catalog: HTTP 404"]);
  });
});
