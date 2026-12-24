import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Indexer } from "@shared/schema";

const mocks = vi.hoisted(() => ({ safeFetch: vi.fn() }));
vi.mock("../ssrf.js", () => ({ safeFetch: mocks.safeFetch }));

import {
  clearHydraCache,
  HYDRA_MAX_BYTES,
  hydraClient,
  loadCatalog,
  matchEntries,
  parseHydraCatalog,
  parseHydraSize,
  pickDownloadLink,
} from "../hydra.js";

const MAGNET = "magnet:?xt=urn:btih:6E2118E42A50A6C07E841675BB3B4BE913969EE5&dn=Hades";
const MAGNET_2 = "magnet:?xt=urn:btih:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&dn=Celeste";

const catalog = {
  name: "Test source",
  downloads: [
    {
      title: "Hades",
      uris: [MAGNET],
      uploadDate: "2026-01-02T00:00:00.000Z",
      fileSize: "6.1 GB",
    },
    {
      title: "Celeste (v1.4.0.0)",
      uris: ["https://files.example/celeste.zip", MAGNET_2],
      uploadDate: "2026-03-04T00:00:00.000Z",
      fileSize: "850 MB",
    },
    { title: "Hoster only", uris: ["https://files.example/game.rar"], fileSize: "1 GB" },
    { title: "", uris: [MAGNET] },
  ],
};

function makeIndexer(overrides: Partial<Indexer> = {}): Indexer {
  return {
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
    ...overrides,
  };
}

const reply = (body: unknown, init?: ResponseInit) =>
  mocks.safeFetch.mockImplementation(
    async () => new Response(typeof body === "string" ? body : JSON.stringify(body), init)
  );

describe("parseHydraSize", () => {
  it("reads sizes written as text", () => {
    expect(parseHydraSize("6.1 GB")).toBe(Math.round(6.1 * 1024 ** 3));
    expect(parseHydraSize("850 MB")).toBe(850 * 1024 ** 2);
    expect(parseHydraSize("1,5 GiB")).toBe(Math.round(1.5 * 1024 ** 3));
    expect(parseHydraSize("1,024 MB")).toBe(1024 * 1024 ** 2);
    expect(parseHydraSize("1,024.5 MB")).toBe(Math.round(1024.5 * 1024 ** 2));
    expect(parseHydraSize(2048)).toBe(2048);
  });

  it("ignores what is not a size", () => {
    expect(parseHydraSize("unknown")).toBeUndefined();
    expect(parseHydraSize("")).toBeUndefined();
    expect(parseHydraSize(null)).toBeUndefined();
    expect(parseHydraSize("0 GB")).toBeUndefined();
    // a hostile value must be refused fast, not backtracked through
    const started = Date.now();
    expect(parseHydraSize(" ".repeat(32_000) + "!")).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(100);
  });
});

describe("pickDownloadLink", () => {
  it("prefers a magnet link", () => {
    expect(pickDownloadLink(["https://x.example/a.rar", MAGNET])).toBe(MAGNET);
  });

  it("accepts a magnet whatever the order of its parameters", () => {
    const magnet = "magnet:?dn=Hades&xt=urn:btih:6E2118E42A50A6C07E841675BB3B4BE913969EE5";
    expect(pickDownloadLink([magnet])).toBe(magnet);
    expect(pickDownloadLink(["magnet:?dn=Hades"])).toBeNull();
  });

  it("refuses direct links, .torrent files included, the downloader would fetch them", () => {
    expect(pickDownloadLink(["https://x.example/a.torrent?id=1"])).toBeNull();
    expect(pickDownloadLink(["https://x.example/a.rar"])).toBeNull();
    expect(pickDownloadLink(["http://x.example/a.torrent"])).toBeNull();
    expect(pickDownloadLink("magnet:?xt=urn:btih:ABC")).toBeNull();
  });
});

describe("parseHydraCatalog", () => {
  it("keeps the entries a torrent client can take", () => {
    const { name, entries } = parseHydraCatalog(catalog);
    expect(name).toBe("Test source");
    expect(entries.map((entry) => entry.title)).toEqual(["Hades", "Celeste (v1.4.0.0)"]);
    expect(entries[1]?.link).toBe(MAGNET_2);
  });

  it("rejects a file that is not a catalog", () => {
    expect(() => parseHydraCatalog([])).toThrow(/JSON object/);
    expect(() => parseHydraCatalog({ name: "x" })).toThrow(/downloads/);
  });

  it("gives every entry a stable, distinct guid", () => {
    const first = parseHydraCatalog(catalog).entries;
    const again = parseHydraCatalog(catalog).entries;
    expect(first.map((entry) => entry.guid)).toEqual(again.map((entry) => entry.guid));
    expect(new Set(first.map((entry) => entry.guid)).size).toBe(first.length);
  });
});

describe("matchEntries", () => {
  const { entries } = parseHydraCatalog(catalog);

  it("needs every word of the query, ignoring case, accents and punctuation", () => {
    expect(matchEntries(entries, "CELESTE").map((e) => e.title)).toEqual(["Celeste (v1.4.0.0)"]);
    expect(matchEntries(entries, "hades celeste")).toEqual([]);
    expect(matchEntries(entries, "")).toEqual([]);
  });
});

describe("hydraClient", () => {
  beforeEach(() => {
    mocks.safeFetch.mockReset();
    clearHydraCache();
  });

  it("returns catalog entries as torrent results in the PC category", async () => {
    reply(catalog);
    const { items, total } = await hydraClient.search(makeIndexer(), { query: "hades" });
    expect(total).toBe(1);
    expect(items[0]).toMatchObject({
      title: "Hades",
      link: MAGNET,
      indexerId: "hydra-1",
      indexerName: "My catalog",
      category: ["4000"],
      downloadType: "torrent",
      size: Math.round(6.1 * 1024 ** 3),
    });
  });

  it("names the indexer in the guid even when another indexer loaded the catalog", async () => {
    reply(catalog);
    await loadCatalog(makeIndexer({ id: "test" }));
    const { items } = await hydraClient.search(makeIndexer(), { query: "hades" });
    expect(items[0]?.guid).toMatch(/^hydra:hydra-1:[0-9a-f]{40}$/);
  });

  it("fetches over HTTPS only and downloads a catalog once for several searches", async () => {
    reply(catalog);
    await hydraClient.search(makeIndexer(), { query: "hades" });
    await hydraClient.search(makeIndexer(), { query: "celeste" });
    expect(mocks.safeFetch).toHaveBeenCalledTimes(1);
    expect(mocks.safeFetch.mock.calls[0]?.[1]).toMatchObject({ httpsOnly: true });
  });

  it("pages the matches", async () => {
    reply({
      downloads: ["A", "B", "C"].map((letter) => ({
        title: `Game ${letter}`,
        uris: [MAGNET],
        uploadDate: `2026-01-0${letter.charCodeAt(0) - 64}T00:00:00Z`,
      })),
    });
    const page = await hydraClient.search(makeIndexer(), { query: "game", limit: 2, offset: 1 });
    expect(page.total).toBe(3);
    expect(page.items.map((item) => item.title)).toEqual(["Game B", "Game A"]);
  });

  it("reports an unreadable catalog without throwing from searchMultiple", async () => {
    mocks.safeFetch.mockResolvedValue(new Response("nope", { status: 404 }));
    const result = await hydraClient.searchMultiple([makeIndexer()], { query: "hades" });
    expect(result.items).toEqual([]);
    expect(result.errors).toEqual(["My catalog: HTTP 404"]);
  });

  it("refuses a file that is not JSON", async () => {
    reply("<html></html>");
    await expect(loadCatalog(makeIndexer())).rejects.toThrow("not valid JSON");
  });

  it("refuses a catalog over the size cap, declared or not", async () => {
    mocks.safeFetch.mockResolvedValue(
      new Response("{}", { headers: { "content-length": String(HYDRA_MAX_BYTES + 1) } })
    );
    await expect(loadCatalog(makeIndexer())).rejects.toThrow(/larger than/);

    clearHydraCache();
    const chunk = new Uint8Array(1024 * 1024).fill(32);
    let sent = 0;
    mocks.safeFetch.mockResolvedValue(
      new Response(
        new ReadableStream({
          pull(controller) {
            if (sent++ > 60) controller.close();
            else controller.enqueue(chunk);
          },
        })
      )
    );
    await expect(loadCatalog(makeIndexer())).rejects.toThrow(/larger than/);
  });

  it("keeps serving the last good copy when a refresh fails, but a test reports the failure", async () => {
    reply(catalog);
    await loadCatalog(makeIndexer());
    mocks.safeFetch.mockRejectedValue(new Error("offline"));
    await expect(loadCatalog(makeIndexer(), { force: true })).rejects.toThrow("offline");
    // searches still use the copy that was kept
    const kept = await loadCatalog(makeIndexer());
    expect(kept.entries).toHaveLength(2);
    await expect(hydraClient.testConnection(makeIndexer())).resolves.toMatchObject({
      success: false,
      message: "offline",
    });
  });

  it("does not let a failed connection test replace the catalog searches use", async () => {
    mocks.safeFetch.mockRejectedValueOnce(new Error("offline"));
    await expect(loadCatalog(makeIndexer(), { force: true })).rejects.toThrow("offline");
    reply(catalog);
    await expect(loadCatalog(makeIndexer())).resolves.toMatchObject({ entries: expect.any(Array) });
  });

  it("serves the last good copy when this caller's deadline passes during a longer refresh", async () => {
    reply(catalog);
    await loadCatalog(makeIndexer());
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      vi.setSystemTime(Date.now() + 2 * 60 * 60 * 1000);
      mocks.safeFetch.mockImplementation(() => new Promise<Response>(() => undefined));
      const waiting = loadCatalog(makeIndexer({ timeoutSeconds: 1 }));
      await vi.advanceTimersByTimeAsync(1500);
      await expect(waiting).resolves.toMatchObject({ entries: expect.any(Array) });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a catalog that answered 429 alone for its Retry-After", async () => {
    mocks.safeFetch.mockImplementation(
      async () => new Response("slow down", { status: 429, headers: { "Retry-After": "900" } })
    );
    await expect(loadCatalog(makeIndexer())).rejects.toMatchObject({
      name: "IndexerRateLimitedError",
      retryAfterMs: 900_000,
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 10 * 60 * 1000);
      mocks.safeFetch.mockClear();
      await expect(loadCatalog(makeIndexer())).rejects.toThrow("429");
      expect(mocks.safeFetch).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("applies a 429 pause to indexers with a longer time budget too", async () => {
    mocks.safeFetch.mockImplementation(
      async () => new Response("slow down", { status: 429, headers: { "Retry-After": "900" } })
    );
    await expect(loadCatalog(makeIndexer({ timeoutSeconds: 1 }))).rejects.toThrow("429");
    mocks.safeFetch.mockClear();
    await expect(loadCatalog(makeIndexer({ timeoutSeconds: 300 }))).rejects.toThrow("429");
    expect(mocks.safeFetch).not.toHaveBeenCalled();
  });

  it("records the pause a failed connection test was given", async () => {
    mocks.safeFetch.mockImplementation(
      async () => new Response("slow down", { status: 429, headers: { "Retry-After": "900" } })
    );
    await expect(loadCatalog(makeIndexer(), { force: true })).rejects.toThrow("429");
    mocks.safeFetch.mockClear();
    await expect(loadCatalog(makeIndexer())).rejects.toThrow("429");
    expect(mocks.safeFetch).not.toHaveBeenCalled();
  });

  it("does not let a failure that started earlier shorten an active pause", async () => {
    let finishSlow: () => void = () => {};
    mocks.safeFetch
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            finishSlow = () => resolve(new Response("gone", { status: 404 }));
          })
      )
      .mockImplementationOnce(
        async () => new Response("slow down", { status: 429, headers: { "Retry-After": "900" } })
      );
    const slow = loadCatalog(makeIndexer({ timeoutSeconds: 30 }));
    const paused = loadCatalog(makeIndexer({ timeoutSeconds: 300 }));
    await expect(paused).rejects.toThrow("429");
    finishSlow();
    await expect(slow).rejects.toThrow("404");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 10 * 60 * 1000);
      mocks.safeFetch.mockClear();
      await expect(loadCatalog(makeIndexer({ timeoutSeconds: 30 }))).rejects.toThrow("429");
      expect(mocks.safeFetch).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not search a disabled catalog", async () => {
    await expect(
      hydraClient.search(makeIndexer({ enabled: false }), { query: "hades" })
    ).rejects.toThrow("disabled");
    expect(mocks.safeFetch).not.toHaveBeenCalled();
  });

  it("does not hold a failure on a short time budget against an indexer willing to wait longer", async () => {
    mocks.safeFetch.mockRejectedValueOnce(new Error("Timed out after 1 s"));
    await expect(loadCatalog(makeIndexer({ timeoutSeconds: 1 }))).rejects.toThrow("Timed out");
    reply(catalog);
    await expect(loadCatalog(makeIndexer({ timeoutSeconds: 300 }))).resolves.toMatchObject({
      entries: expect.any(Array),
    });
  });

  it("fetches over HTTPS on every hop without pinning the origin", async () => {
    reply(catalog);
    await loadCatalog(makeIndexer());
    expect(mocks.safeFetch.mock.calls[0]?.[1]).toMatchObject({ httpsOnly: true });
    expect(mocks.safeFetch.mock.calls[0]?.[1]).not.toHaveProperty("requireHttps");
  });

  it("does not crash when a search was cancelled before the download failed", async () => {
    mocks.safeFetch.mockRejectedValue(new Error("boom"));
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    await expect(loadCatalog(makeIndexer(), { signal: controller.signal })).rejects.toThrow(
      "cancelled"
    );
    // let the failed download settle: an unhandled rejection would fail the run
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

  it("lets a cancelled search stop waiting without failing the others", async () => {
    let release: (response: Response) => void = () => {};
    mocks.safeFetch.mockImplementation(
      () => new Promise<Response>((resolve) => (release = resolve))
    );
    const controller = new AbortController();
    const first = loadCatalog(makeIndexer(), { signal: controller.signal });
    const second = loadCatalog(makeIndexer());
    controller.abort(new Error("cancelled"));
    await expect(first).rejects.toThrow("cancelled");
    release(new Response(JSON.stringify(catalog)));
    await expect(second).resolves.toMatchObject({ name: "Test source" });
    // the cancellation is not remembered as a catalog failure
    await expect(loadCatalog(makeIndexer())).resolves.toMatchObject({ name: "Test source" });
    expect(mocks.safeFetch).toHaveBeenCalledTimes(1);
  });

  it("runs its own download for a connection test instead of joining a search's", async () => {
    let failSearch: (error: Error) => void = () => {};
    mocks.safeFetch.mockImplementationOnce(
      () => new Promise<Response>((_resolve, reject) => (failSearch = reject))
    );
    const search = loadCatalog(makeIndexer());
    reply(catalog);
    const test = hydraClient.testConnection(makeIndexer());
    failSearch(new Error("search download failed"));
    await expect(search).rejects.toThrow("search download failed");
    await expect(test).resolves.toMatchObject({ success: true });
    expect(mocks.safeFetch).toHaveBeenCalledTimes(2);
  });

  it("tests a connection by counting the releases", async () => {
    reply(catalog);
    await expect(hydraClient.testConnection(makeIndexer())).resolves.toEqual({
      success: true,
      message: '"Test source" loaded: 2 releases.',
    });
    mocks.safeFetch.mockRejectedValue(new Error("Invalid or unsafe URL"));
    clearHydraCache();
    await expect(hydraClient.testConnection(makeIndexer())).resolves.toEqual({
      success: false,
      message: "Invalid or unsafe URL",
    });
  });
});
