import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";
import { newznabClient } from "../newznab.js";
import { DEFAULT_GAME_CATEGORIES, resolveSearchCategories } from "../indexer-caps.js";
import { routesLogger } from "../logger.js";

vi.mock("../ssrf.js", () => ({
  isSafeUrl: vi.fn(),
  safeFetch: vi.fn(),
}));

vi.mock("../logger.js", () => ({
  routesLogger: {
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
  },
}));

import { isSafeUrl, safeFetch } from "../ssrf.js";

const mockIndexer = {
  id: 1,
  name: "My Newznab",
  url: "http://example.com/api",
  apiKey: "secret",
  protocol: "newznab" as const,
  enabled: true,
  priority: 1,
  rssEnabled: true,
  autoSearchEnabled: true,
  allowInsecureLan: false,
  categories: [],
};

const mockCapsXml = `<?xml version="1.0" encoding="UTF-8"?>
<caps>
  <server title="My Newznab" />
  <categories>
    <category id="1000" name="Console">
      <subcat id="1010" name="NDS"/>
      <subcat id="1020" name="PSP"/>
    </category>
    <category id="4000" name="PC">
      <subcat id="4050" name="Games"/>
    </category>
  </categories>
</caps>`;

const mockSearchXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:newznab="http://www.newznab.com/dtd/2010/newznab/1.0">
  <channel>
    <title>My Newznab</title>
    <item>
      <title>Test Game</title>
      <guid isPermaLink="true">123456</guid>
      <link>http://example.com/get/123456</link>
      <pubDate>Thu, 21 Feb 2026 12:00:00 +0000</pubDate>
      <category>4000</category>
      <category>4050</category>
      <enclosure url="http://example.com/get/123456" length="102400" type="application/x-nzb" />
      <newznab:attr name="category" value="4000" />
      <newznab:attr name="category" value="4050" />
      <newznab:attr name="size" value="102400" />
      <newznab:attr name="grabs" value="5" />
      <newznab:attr name="files" value="1" />
      <newznab:attr name="poster" value="poster@example.com" />
      <newznab:attr name="group" value="alt.binaries.games" />
    </item>
  </channel>
</rss>`;

const mockCapsWithVersionXml = `<?xml version="1.0" encoding="UTF-8"?>
<caps>
  <server title="My Newznab" version="7.8.9" />
</caps>`;

describe("NewznabClient", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("search", () => {
    it("should reject unsafe URLs", async () => {
      (isSafeUrl as Mock).mockResolvedValue(false);

      await expect(newznabClient.search(mockIndexer, { query: "test" })).rejects.toThrow(
        "Unsafe URL detected"
      );
    });

    it("should search successfully and parse results", async () => {
      (isSafeUrl as Mock).mockResolvedValue(true);
      (safeFetch as Mock).mockResolvedValue({
        ok: true,
        text: async () => mockSearchXml,
      });

      const results = await newznabClient.search(mockIndexer, {
        query: "test",
        limit: 10,
        offset: 0,
      });

      expect(safeFetch).toHaveBeenCalled();
      expect(results).toHaveLength(1);
      expect(results[0].title).toBe("Test Game");
      expect(results[0].size).toBe(102400);
      expect(results[0].grabs).toBe(5);
      expect(results[0].files).toBe(1);
      expect(results[0].category).toContain("4000");
    });

    it("should filter results by category correctly", async () => {
      (isSafeUrl as Mock).mockResolvedValue(true);
      (safeFetch as Mock).mockResolvedValue({
        ok: true,
        text: async () => mockSearchXml,
      });

      // Categories match
      const results1 = await newznabClient.search(mockIndexer, {
        query: "test",
        category: ["4050"],
      });
      expect(results1).toHaveLength(1);

      // Parent category match (if request is 4000, item category is 4050, then it matches)
      const results2 = await newznabClient.search(mockIndexer, {
        query: "test",
        category: ["4000"],
      });
      expect(results2).toHaveLength(1);

      // Categories don't match
      const results3 = await newznabClient.search(mockIndexer, {
        query: "test",
        category: ["5000"],
      });
      expect(results3).toHaveLength(0);
    });

    it("should handle error response", async () => {
      (isSafeUrl as Mock).mockResolvedValue(true);
      (safeFetch as Mock).mockResolvedValue({
        ok: false,
        status: 500,
        statusText: "Server Error",
      });

      await expect(newznabClient.search(mockIndexer, { query: "test" })).rejects.toThrow(
        "HTTP 500: Server Error"
      );
    });

    it.each([
      ["no request or configured categories", undefined, []],
      ["request categories only", ["2000"], []],
      ["configured categories matching the game defaults", undefined, ["4000", "1000"]],
      ["configured categories mixing game and non-game IDs", undefined, ["4000", "8000"]],
      ["configured categories entirely outside the game ranges", undefined, ["8000"]],
      ["request categories overriding configured ones", ["2000"], ["4000", "1000"]],
    ] as const)(
      "sends the `cat` param resolved by resolveSearchCategories: %s",
      async (_label, requested, configured) => {
        (isSafeUrl as Mock).mockResolvedValue(true);
        (safeFetch as Mock).mockResolvedValue({
          ok: true,
          text: async () => mockSearchXml,
        });
        const indexer = { ...mockIndexer, categories: [...configured] };

        await newznabClient.search(indexer, {
          query: "test",
          category: requested ? [...requested] : undefined,
        });

        const [url] = (safeFetch as Mock).mock.calls[0] as [string];
        const expected = resolveSearchCategories(requested, configured).join(",");
        expect(new URL(url).searchParams.get("cat")).toBe(expected);
        // Regression: assert against the raw request URL, not a decoded view.
        // URLSearchParams would percent-encode the separator commas (`%2C`),
        // and Newznab indexers that split `cat` without URL-decoding see that
        // as a single opaque category instead of a list.
        expect(url).toContain(`cat=${expected}`);
      }
    );

    it("scopes the comma-literal fix to cat: q and apikey commas stay URL-encoded", async () => {
      (isSafeUrl as Mock).mockResolvedValue(true);
      (safeFetch as Mock).mockResolvedValue({
        ok: true,
        text: async () => mockSearchXml,
      });
      const indexer = {
        ...mockIndexer,
        url: "https://example.com/api",
        apiKey: "key,part",
        allowInsecureLan: true,
        categories: ["4000", "1000"],
      };

      await newznabClient.search(indexer, { query: "Hello, World" });

      const [url] = (safeFetch as Mock).mock.calls[0] as [string];
      // cat separators must be literal so indexers that split on "," see both IDs...
      expect(url).toContain("cat=4000,1000");
      // ...but commas in other params must keep their normal encoding. The fix is
      // scoped to cat and must not rewrite q or the credential.
      expect(url).toContain("q=Hello%2C+World");
      expect(url).toContain("apikey=key%2Cpart");
      expect(url).not.toContain("q=Hello,+World");
      expect(url).not.toContain("apikey=key,part");
      const parsed = new URL(url);
      expect(parsed.searchParams.get("q")).toBe("Hello, World");
      expect(parsed.searchParams.get("apikey")).toBe("key,part");
    });

    it("keeps reserved characters inside a category value encoded", async () => {
      (isSafeUrl as Mock).mockResolvedValue(true);
      (safeFetch as Mock).mockResolvedValue({
        ok: true,
        text: async () => mockSearchXml,
      });
      const indexer = {
        ...mockIndexer,
        url: "https://example.com/api",
        allowInsecureLan: true,
        categories: ["4000&t=caps#x", "1000"],
      };

      await newznabClient.search(indexer, { query: "game" });

      const [url] = (safeFetch as Mock).mock.calls[0] as [string];
      // Only the separator commas become literal; the value cannot inject a parameter.
      const parsed = new URL(url);
      expect(parsed.searchParams.get("t")).toBe("search");
      expect(parsed.searchParams.get("cat")).toBe("4000&t=caps#x,1000");
      expect(url).toContain("cat=4000%26t%3Dcaps%23x,1000");
    });
  });

  describe("getCategories", () => {
    it("should get categories successfully", async () => {
      (isSafeUrl as Mock).mockResolvedValue(true);
      (safeFetch as Mock).mockResolvedValue({
        ok: true,
        text: async () => mockCapsXml,
      });

      const categories = await newznabClient.getCategories(mockIndexer);

      expect(categories.length).toBe(5); // 1000, 1010, 1020, 4000, 4050
      expect(categories).toEqual(
        expect.arrayContaining([
          { id: "1000", name: "Console" },
          { id: "1010", name: "Console > NDS" },
          { id: "1020", name: "Console > PSP" },
          { id: "4000", name: "PC" },
        ])
      );
    });

    it("falls back to default game categories instead of throwing when caps discovery fails entirely", async () => {
      (isSafeUrl as Mock).mockResolvedValue(true);
      (safeFetch as Mock).mockRejectedValue(new Error("ECONNREFUSED"));

      const categories = await newznabClient.getCategories(mockIndexer);

      expect(categories).toEqual(DEFAULT_GAME_CATEGORIES);
    });

    it("tries a second caps URL variant when the first one fails outright", async () => {
      // A bare-root indexer URL (no /api path segment) produces two distinct
      // candidates: the normalized (buildApiUrl) form and the raw URL as-is.
      const rootIndexer = { ...mockIndexer, url: "http://example.com", allowInsecureLan: true };
      (isSafeUrl as Mock).mockResolvedValue(true);
      (safeFetch as Mock)
        .mockRejectedValueOnce(new Error("ECONNREFUSED"))
        .mockResolvedValueOnce({ ok: true, text: async () => mockCapsXml });

      const categories = await newznabClient.getCategories(rootIndexer);

      expect(categories).toHaveLength(5);
      expect(safeFetch).toHaveBeenCalledTimes(2);
      const [firstUrl, secondUrl] = (safeFetch as Mock).mock.calls.map((call) => call[0] as string);
      expect(firstUrl).toBe("http://example.com/api?t=caps&apikey=secret");
      expect(secondUrl).toBe("http://example.com/?t=caps&apikey=secret");
    });
  });

  describe("testConnection", () => {
    it("should return success for valid connection", async () => {
      (isSafeUrl as Mock).mockResolvedValue(true);
      (safeFetch as Mock).mockResolvedValue({
        ok: true,
        text: async () => mockCapsXml,
      });

      const result = await newznabClient.testConnection(mockIndexer);
      expect(result.success).toBe(true);
      expect(result.message).toBe("Connection successful");
    });

    it("should handle failed HTTP response", async () => {
      (isSafeUrl as Mock).mockResolvedValue(true);
      (safeFetch as Mock).mockResolvedValue({
        ok: false,
        status: 401,
      });

      const result = await newznabClient.testConnection(mockIndexer);
      expect(result.success).toBe(false);
      expect(result.message).toContain("HTTP 401");
    });

    it("should handle error XML response", async () => {
      (isSafeUrl as Mock).mockResolvedValue(true);
      (safeFetch as Mock).mockResolvedValue({
        ok: true,
        text: async () =>
          '<?xml version="1.0" encoding="UTF-8"?><error description="Invalid API Key" />',
      });

      const result = await newznabClient.testConnection(mockIndexer);
      expect(result.success).toBe(false);
      expect(result.message).toBe("Invalid API Key");
    });
  });

  describe("logVersionInfo", () => {
    it("logs newznab server version from caps without duplicating api", async () => {
      (isSafeUrl as Mock).mockResolvedValue(true);
      (safeFetch as Mock).mockResolvedValue({
        ok: true,
        text: async () => mockCapsWithVersionXml,
      });

      await newznabClient.logVersionInfo({ ...mockIndexer, allowInsecureLan: true });

      expect(isSafeUrl).toHaveBeenNthCalledWith(1, "http://example.com/api");
      expect(isSafeUrl).toHaveBeenNthCalledWith(2, "http://example.com/api?apikey=secret&t=caps");
      expect(safeFetch).toHaveBeenCalledWith("http://example.com/api?apikey=secret&t=caps", {
        signal: expect.any(AbortSignal),
        requireHttps: false,
      });

      expect(routesLogger.info).toHaveBeenCalledWith(
        expect.objectContaining({
          indexer: "My Newznab",
          protocol: "newznab",
          serverTitle: "My Newznab",
          serverVersion: "7.8.9",
        }),
        "Indexer version probe completed"
      );
    });

    it("logs newznab server version from the api caps endpoint when the configured URL omits it", async () => {
      (isSafeUrl as Mock).mockResolvedValue(true);
      (safeFetch as Mock).mockResolvedValue({
        ok: true,
        text: async () => mockCapsWithVersionXml,
      });

      await newznabClient.logVersionInfo({
        ...mockIndexer,
        url: "http://example.com",
        allowInsecureLan: true,
      });

      expect(isSafeUrl).toHaveBeenNthCalledWith(1, "http://example.com");
      expect(isSafeUrl).toHaveBeenNthCalledWith(2, "http://example.com/api?apikey=secret&t=caps");
      expect(safeFetch).toHaveBeenCalledWith("http://example.com/api?apikey=secret&t=caps", {
        signal: expect.any(AbortSignal),
        requireHttps: false,
      });
    });
  });

  describe("searchMultipleIndexers", () => {
    it("should combine results", async () => {
      (isSafeUrl as Mock).mockResolvedValue(true);
      (safeFetch as Mock).mockResolvedValue({
        ok: true,
        text: async () => mockSearchXml,
      });

      // It searches in parallel
      const res = await newznabClient.searchMultipleIndexers(
        [mockIndexer, { ...mockIndexer, name: "Indexer2" }],
        { query: "test" }
      );

      // each indexer resolves 1 result
      // There's a problem with searchMultipleIndexers the way the client is written because the logic in searchMultipleIndexers looks a little strange but does concat items.
      expect(res.results.items.length).toBe(2);
    });

    it("does not apply the limit or offset again to the merged results (issue #1461)", async () => {
      (isSafeUrl as Mock).mockResolvedValue(true);
      const xmlWithItems = (prefix: string, count: number) =>
        `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:newznab="http://www.newznab.com/dtd/2010/newznab/1.0"><channel>${Array.from(
          { length: count },
          (_, i) =>
            `<item><title>${prefix} ${i}</title><guid>${prefix}-${i}</guid><link>http://example.com/get/${prefix}-${i}</link><pubDate>Thu, 21 Feb 2026 12:00:0${i} +0000</pubDate><category>4000</category><enclosure url="http://example.com/get/${prefix}-${i}" length="1" type="application/x-nzb" /></item>`
        ).join("")}</channel></rss>`;
      (safeFetch as Mock)
        .mockResolvedValueOnce({ ok: true, text: async () => xmlWithItems("A", 3) })
        .mockResolvedValueOnce({ ok: true, text: async () => xmlWithItems("B", 3) });

      const res = await newznabClient.searchMultipleIndexers(
        [mockIndexer, { ...mockIndexer, id: "indexer-b", name: "Indexer B" }],
        { query: "test", limit: 3, offset: 3 }
      );

      // Each indexer returns its own page of 3; neither is cut by a shared limit or offset
      expect(res.results.items.length).toBe(6);
      expect(res.results.total).toBe(6);
    });

    it("should handle errors from one indexer gracefully", async () => {
      (isSafeUrl as Mock).mockResolvedValueOnce(true).mockResolvedValueOnce(false);

      (safeFetch as Mock).mockResolvedValue({
        ok: true,
        text: async () => mockSearchXml,
      });

      const res = await newznabClient.searchMultipleIndexers(
        [mockIndexer, { ...mockIndexer, id: "indexer-2", name: "Indexer2" }],
        { query: "test" }
      );
      expect(res.results.items.length).toBe(1);
      expect(res.errors.length).toBe(1);
    });
  });
});

describe("NewznabClient — HTTP API-key policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (isSafeUrl as Mock).mockResolvedValue(true);
  });

  const httpsIndexer = { ...mockIndexer, url: "https://example.com/api", allowInsecureLan: false };

  const cases: Array<{
    name: string;
    xml: string;
    indexer: typeof mockIndexer;
    invoke: (indexer: typeof mockIndexer) => Promise<unknown>;
    expectApiKey: boolean;
  }> = [
    {
      name: "omits the API key from a search request to an HTTP indexer without allowInsecureLan",
      xml: mockSearchXml,
      indexer: { ...mockIndexer, allowInsecureLan: false },
      invoke: (indexer) => newznabClient.search(indexer, { query: "test" }),
      expectApiKey: false,
    },
    {
      name: "includes the API key in a search request to an HTTP indexer with allowInsecureLan",
      xml: mockSearchXml,
      indexer: { ...mockIndexer, allowInsecureLan: true },
      invoke: (indexer) => newznabClient.search(indexer, { query: "test" }),
      expectApiKey: true,
    },
    {
      name: "includes the API key in a search request to an HTTPS indexer",
      xml: mockSearchXml,
      indexer: httpsIndexer,
      invoke: (indexer) => newznabClient.search(indexer, { query: "test" }),
      expectApiKey: true,
    },
    {
      name: "omits the API key from a testConnection request to an HTTP indexer without allowInsecureLan",
      xml: mockCapsXml,
      indexer: { ...mockIndexer, allowInsecureLan: false },
      invoke: (indexer) => newznabClient.testConnection(indexer),
      expectApiKey: false,
    },
    {
      name: "includes the API key in a testConnection request to an HTTPS indexer",
      xml: mockCapsXml,
      indexer: httpsIndexer,
      invoke: (indexer) => newznabClient.testConnection(indexer),
      expectApiKey: true,
    },
  ];

  it.each(cases)("$name", async ({ xml, indexer, invoke, expectApiKey }) => {
    (safeFetch as Mock).mockResolvedValue({ ok: true, text: async () => xml });
    await invoke(indexer);
    const [url] = (safeFetch as Mock).mock.calls[0] as [string];
    if (expectApiKey) {
      expect(new URL(url).searchParams.get("apikey")).toBe("secret");
    } else {
      expect(new URL(url).searchParams.has("apikey")).toBe(false);
    }
  });
});
