import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  parseString: vi.fn(),
  safeFetch: vi.fn(),
  extractItemLinks: vi.fn(),
  parserOptions: [] as unknown[],
}));

vi.mock("rss-parser", () => ({
  default: class {
    constructor(options?: unknown) {
      mocks.parserOptions.push(options);
    }
    parseString = mocks.parseString;
  },
}));
vi.mock("../ssrf.js", () => ({ safeFetch: mocks.safeFetch }));
vi.mock("../ddl-feed.js", () => ({ extractItemLinks: mocks.extractItemLinks }));
vi.mock("../storage.js");
vi.mock("../igdb.js");

import { RssService, discoverItemFields } from "../rss.js";
import { storage } from "../storage.js";
import type { RssFeed } from "../../shared/schema.js";

const XML = `<?xml version="1.0"?><rss xmlns:dc="http://purl.org/dc/elements/1.1/"><channel>
<item><title>Game</title><link>https://blog.example/game</link><dc:creator>x</dc:creator>
<downloads>https://1fichier.com/?a</downloads></item></channel></rss>`;

describe("discoverItemFields", () => {
  it("ignores items and fields written inside CDATA and comments", () => {
    const xml =
      "<rss><channel><!-- <item><fake/></item> --><description><![CDATA[<item><cdata/></item>]]></description>" +
      "<item><title>a</title><real>1</real></item></channel></rss>";
    expect(discoverItemFields(xml)).toEqual(["title", "real"]);
  });

  it("lists the element names of the first item", () => {
    expect(discoverItemFields(XML)).toEqual(["title", "link", "dc:creator", "downloads"]);
  });

  it("finds fields that only a later item uses, within the first items", () => {
    const xml = `<rss><channel><title>x</title>
      <item><title>a</title></item><item><title>b</title><extra>1</extra></item></channel></rss>`;
    expect(discoverItemFields(xml)).toEqual(["title", "extra"]);
  });

  it("scans a malformed document in linear time", () => {
    const xml = `<item><a>` + "<item".repeat(60_000);
    const started = Date.now();
    discoverItemFields(xml);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("reads Atom entries too and tolerates a feed with no items", () => {
    expect(discoverItemFields("<feed><entry><id>1</id><title>t</title></entry></feed>")).toEqual([
      "id",
      "title",
    ]);
    expect(discoverItemFields("<rss><channel></channel></rss>")).toEqual([]);
  });
});

describe("RssService.previewFeed", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.parserOptions.length = 0;
    mocks.safeFetch.mockResolvedValue({ ok: true, text: async () => XML });
  });

  it("reports the fields and first items, asking the parser for the custom ones", async () => {
    mocks.parseString.mockResolvedValue({
      items: [
        { title: "Game", link: "https://blog.example/game", downloads: "https://1fichier.com/?a" },
        {
          title: "Other",
          downloads: "x".repeat(450) + " https://1fichier.com/?z",
          nested: { ignored: true },
        },
      ],
    });
    const preview = await new RssService().previewFeed("https://blog.example/feed");
    expect(preview.fields).toEqual(["title", "link", "downloads"]);
    expect(preview.items).toHaveLength(2);
    expect(preview.items[1]?.downloads).toHaveLength(400);
    // URL counts come from the full value, not the cut one (the link sits past the cut).
    expect(preview.urlCounts[1]?.downloads).toBe(1);
    expect(preview.urlCounts[0]).toMatchObject({ link: 1, downloads: 1 });
    expect(preview.textUrlCounts).toEqual([0, 0]);
    expect(preview.items[1]).not.toHaveProperty("nested");
    // Built-in fields are not asked for again; the custom ones are.
    expect(mocks.parserOptions.at(-1)).toEqual({
      customFields: { feed: [], item: ["dc:creator", "downloads"] },
    });
  });

  it("fails when the feed cannot be fetched", async () => {
    mocks.safeFetch.mockResolvedValue({ ok: false, statusText: "Not Found" });
    await expect(new RssService().previewFeed("https://blog.example/feed")).rejects.toThrow(
      "Failed to fetch feed: Not Found"
    );
  });
});

describe("feed mapping on refresh", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.parserOptions.length = 0;
    mocks.safeFetch.mockResolvedValue({ ok: true, text: async () => XML });
    mocks.extractItemLinks.mockResolvedValue(["https://1fichier.com/?a"]);
    vi.mocked(storage.getRssFeedItemByGuid).mockResolvedValue(undefined);
    vi.mocked(storage.addRssFeedItem).mockResolvedValue({ id: "i1" } as never);
    vi.mocked(storage.getRssFeedItem).mockResolvedValue(undefined);
    vi.mocked(storage.updateRssFeed).mockResolvedValue(undefined as never);
  });

  const feed = (mapping: RssFeed["mapping"]) =>
    ({
      id: "f1",
      name: "DDL",
      url: "https://blog.example/feed",
      enabled: true,
      type: "custom",
      extractLinks: true,
      mapping,
    }) as RssFeed;

  it("uses the mapped title and link fields and scans only the chosen links field", async () => {
    mocks.parseString.mockResolvedValue({
      items: [
        {
          title: "ignored",
          "dc:creator": "Mapped title",
          link: "https://blog.example/post",
          downloads: "https://1fichier.com/?a",
          guid: "g1",
        },
      ],
    });
    await new RssService().refreshFeed(
      feed({ titleField: "dc:creator", linkField: "link", linksField: "downloads" })
    );
    expect(storage.addRssFeedItem).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Mapped title", links: ["https://1fichier.com/?a"] })
    );
    expect(mocks.extractItemLinks).toHaveBeenCalledWith(
      expect.objectContaining({ downloads: "https://1fichier.com/?a" }),
      "https://blog.example/feed",
      "downloads"
    );
    // The parser was asked for the custom fields the mapping points at.
    expect(mocks.parserOptions.at(-1)).toEqual({
      customFields: { feed: [], item: ["dc:creator", "downloads"] },
    });
  });

  it("reads an item stored without links again once a links field is mapped", async () => {
    mocks.parseString.mockResolvedValue({
      items: [
        {
          title: "T",
          link: "https://blog.example/p",
          downloads: "https://1fichier.com/?a",
          guid: "g1",
        },
      ],
    });
    vi.mocked(storage.getRssFeedItemByGuid).mockResolvedValue({
      id: "i1",
      feedId: "f1",
      links: [],
      magnetLink: null,
    } as never);
    vi.mocked(storage.updateRssFeedItem).mockResolvedValue(undefined as never);
    await new RssService().refreshFeed(
      feed({ titleField: "title", linkField: "link", linksField: "downloads" })
    );
    expect(storage.updateRssFeedItem).toHaveBeenCalledWith("i1", {
      links: ["https://1fichier.com/?a"],
    });
  });

  it("does not build a custom parser for the default mapping", async () => {
    mocks.parseString.mockResolvedValue({
      items: [{ title: "T", link: "https://blog.example/p", guid: "g1" }],
    });
    mocks.parserOptions.length = 0;
    await new RssService().refreshFeed(feed({ titleField: "title", linkField: "link" }));
    // Only the service's own parser (built without options) exists.
    expect(mocks.parserOptions.filter((o) => o !== undefined)).toEqual([]);
  });
});
