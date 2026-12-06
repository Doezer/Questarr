import { describe, it, expect, vi, beforeEach } from "vitest";
import { RssService } from "../rss.js";
import { storage } from "../storage.js";
import { igdbClient } from "../igdb.js";

const mocks = vi.hoisted(() => ({
  parseString: vi.fn(),
  safeFetch: vi.fn(),
}));

vi.mock("rss-parser", () => {
  return {
    default: class {
      parseString = mocks.parseString;
    },
  };
});

vi.mock("../ssrf.js", () => ({
  safeFetch: mocks.safeFetch,
}));

vi.mock("../storage.js");
vi.mock("../igdb.js");

describe("RssService", () => {
  let rssService: RssService;

  beforeEach(() => {
    vi.clearAllMocks();
    // Default to safe fetch for tests
    mocks.safeFetch.mockResolvedValue({
      ok: true,
      text: vi.fn().mockResolvedValue("<xml></xml>"),
    });

    rssService = new RssService();
  });

  it("stores the magnet link of an item and fills it in on items stored before", async () => {
    const feed = { id: "f1", name: "FitGirl", url: "http://x/feed", enabled: true, type: "preset" };
    vi.mocked(storage.getAllRssFeeds).mockResolvedValue([
      feed,
    ] as unknown as import("../../shared/schema").RssFeed[]);
    const html = '<a href="magnet:?xt=urn:btih:ABC&#038;dn=G">m</a>';
    mocks.parseString.mockResolvedValue({
      items: [
        { title: "New", link: "http://x/new", guid: "new", "content:encoded": html },
        { title: "Old", link: "http://x/old", guid: "old", "content:encoded": html },
      ],
    });
    vi.mocked(storage.getRssFeedItemByGuid).mockImplementation(async (guid: string) =>
      guid === "old"
        ? ({
            id: "old-id",
            feedId: "f1",
            magnetLink: null,
          } as unknown as import("../../shared/schema").RssFeedItem)
        : undefined
    );
    vi.mocked(storage.addRssFeedItem).mockResolvedValue({ id: "n1" } as never);

    await rssService.refreshFeeds();

    expect(storage.addRssFeedItem).toHaveBeenCalledWith(
      expect.objectContaining({ guid: "new", magnetLink: "magnet:?xt=urn:btih:ABC&dn=G" })
    );
    expect(storage.updateRssFeedItem).toHaveBeenCalledWith("old-id", {
      magnetLink: "magnet:?xt=urn:btih:ABC&dn=G",
    });
  });

  it("seeds the FitGirl and DODI feeds on a fresh install", async () => {
    vi.mocked(storage.getAllRssFeeds).mockResolvedValue([]);
    await rssService.initialize();
    expect(storage.addRssFeeds).toHaveBeenCalledTimes(1);
    const urls = vi.mocked(storage.addRssFeeds).mock.calls[0]![0].map((f) => f.url);
    expect(urls).toEqual(["https://fitgirl-repacks.site/feed/", "https://dodi-repacks.site/feed/"]);
  });

  it("strips the DODI post number and tag before the IGDB lookup", async () => {
    vi.mocked(igdbClient.searchGames).mockResolvedValue([]);
    const svc = rssService as unknown as { matchGame(t: string): Promise<unknown> };
    await svc.matchGame(
      "880- Cyberpunk 2077: Ultimate Edition (v2.5 HotFix + All DLCs + MULTi19) (From 67.7 GB) [DODI Repack]"
    );
    await svc.matchGame("1942 - Complete Edition [FitGirl Repack]");
    await svc.matchGame("2367- Thief The Dark Project Remastered (v1.0 + MULTi9) [DODI Repack]");
    const queries = vi.mocked(igdbClient.searchGames).mock.calls.map(([q]) => q);
    expect(queries).toEqual([
      "Cyberpunk 2077: Ultimate Edition",
      "1942", // a number that is the game's name outside DODI feeds
      "Thief The Dark Project Remastered",
    ]);
  });

  it("should refresh feeds and store new items", async () => {
    const mockFeed = {
      id: "feed-1",
      name: "Test Feed",
      url: "http://test.com/rss",
      enabled: true,
      type: "custom",
      mapping: null,
    };

    vi.mocked(storage.getAllRssFeeds).mockResolvedValue([
      mockFeed,
    ] as unknown as import("../../shared/schema").RssFeed[]);
    vi.mocked(storage.getRssFeedItemByGuid).mockResolvedValue(undefined); // Item doesn't exist

    mocks.parseString.mockResolvedValue({
      items: [
        {
          title: "My Game v1.0 - Repack",
          link: "http://test.com/game",
          pubDate: "2023-01-01T00:00:00.000Z",
          guid: "guid-1",
        },
      ],
    });

    vi.mocked(igdbClient.searchGames).mockResolvedValue([
      {
        id: 123,
        name: "My Game",
        cover: { id: 1, url: "//images.igdb.com/igdb/image/upload/t_thumb/123.jpg" },
      } as unknown as import("../igdb").IGDBGame,
    ]);

    // Mock addRssFeedItem to return an item with ID so background process can use it
    vi.mocked(storage.addRssFeedItem).mockResolvedValue({
      id: "item-1",
      title: "My Game v1.0 - Repack",
    } as unknown as import("../../shared/schema").RssFeedItem);

    // Mock getRssFeedItem for background process
    vi.mocked(storage.getRssFeedItem).mockResolvedValue({
      id: "item-1",
      title: "My Game v1.0 - Repack",
      igdbGameId: null,
    } as unknown as import("../../shared/schema").RssFeedItem);

    await rssService.refreshFeeds();

    expect(storage.getAllRssFeeds).toHaveBeenCalled();
    expect(mocks.safeFetch).toHaveBeenCalledWith(mockFeed.url);
    expect(mocks.parseString).toHaveBeenCalledWith("<xml></xml>");

    // 1. Check immediate insertion (should have null matches)
    expect(storage.addRssFeedItem).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "My Game v1.0 - Repack",
        guid: "guid-1",
        igdbGameId: null,
        igdbGameName: null,
      })
    );

    // 2. Wait for background processing
    await new Promise((resolve) => setTimeout(resolve, 10));

    // 3. Verify background matching behaviors
    expect(igdbClient.searchGames).toHaveBeenCalledWith("My Game", 1);

    expect(storage.updateRssFeedItem).toHaveBeenCalledWith(
      "item-1",
      expect.objectContaining({
        igdbGameId: 123,
        igdbGameName: "My Game",
      })
    );

    expect(storage.updateRssFeed).toHaveBeenCalledWith(
      mockFeed.id,
      expect.objectContaining({ status: "ok" })
    );
  });

  it("should handle parsing errors gracefully", async () => {
    const mockFeed = {
      id: "feed-1",
      name: "Test Feed",
      url: "http://test.com/rss",
      enabled: true,
    };

    vi.mocked(storage.getAllRssFeeds).mockResolvedValue([
      mockFeed,
    ] as unknown as import("../../shared/schema").RssFeed[]);
    mocks.parseString.mockRejectedValue(new Error("Parsing failed"));

    await rssService.refreshFeeds();

    expect(storage.updateRssFeed).toHaveBeenCalledWith(
      mockFeed.id,
      expect.objectContaining({
        status: "error",
        errorMessage: "Parsing failed",
      })
    );
  });

  it("should handle SSRF/unsafe URL errors gracefully", async () => {
    const mockFeed = {
      id: "feed-unsafe",
      name: "Unsafe Feed",
      url: "http://169.254.169.254/latest/meta-data",
      enabled: true,
    };

    vi.mocked(storage.getAllRssFeeds).mockResolvedValue([
      mockFeed,
    ] as unknown as import("../../shared/schema").RssFeed[]);

    // Mock safeFetch to reject
    mocks.safeFetch.mockRejectedValue(new Error("Invalid or unsafe URL"));

    await rssService.refreshFeeds();

    expect(mocks.parseString).not.toHaveBeenCalled();
    expect(storage.updateRssFeed).toHaveBeenCalledWith(
      mockFeed.id,
      expect.objectContaining({
        status: "error",
        errorMessage: expect.stringMatching(/Invalid or unsafe URL/),
      })
    );
  });

  it("should respect custom mappings", async () => {
    const mockFeed = {
      id: "feed-custom",
      name: "Custom Feed",
      url: "http://custom.com/rss",
      enabled: true,
      mapping: { titleField: "customTitle", linkField: "customLink" },
    };

    vi.mocked(storage.getAllRssFeeds).mockResolvedValue([
      mockFeed,
    ] as unknown as import("../../shared/schema").RssFeed[]);

    mocks.parseString.mockResolvedValue({
      items: [
        {
          customTitle: "Custom Game Title",
          customLink: "http://custom.com/game",
          guid: "guid-custom",
        },
      ],
    });

    await rssService.refreshFeeds();

    expect(storage.addRssFeedItem).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Custom Game Title",
        link: "http://custom.com/game",
      })
    );
  });

  it("should use cache for IGDB lookups", async () => {
    const mockFeed = {
      id: "feed-1",
      url: "url",
      enabled: true,
    } as import("../../shared/schema").RssFeed;
    vi.mocked(storage.getAllRssFeeds).mockResolvedValue([mockFeed]);

    mocks.parseString.mockResolvedValue({
      items: [
        { title: "Game A v1", link: "l1", guid: "g1" },
        { title: "Game A v2", link: "l2", guid: "g2" },
      ],
    });

    vi.mocked(igdbClient.searchGames).mockResolvedValue([
      { id: 1, name: "Game A" } as unknown as import("../igdb").IGDBGame,
    ]);

    // Mock returns
    vi.mocked(storage.addRssFeedItem).mockImplementation(
      async (item) =>
        ({
          ...item,
          id: Math.random().toString(),
        }) as unknown as import("../../shared/schema").RssFeedItem
    );
    vi.mocked(storage.getRssFeedItem).mockImplementation(
      async (id) =>
        ({ title: "Game A", id }) as unknown as import("../../shared/schema").RssFeedItem
    );

    await rssService.refreshFeeds();

    // Wait for background processing
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Should be called once per unique game name extraction
    expect(igdbClient.searchGames).toHaveBeenCalledTimes(1);
    expect(storage.addRssFeedItem).toHaveBeenCalledTimes(2);
  });

  it("joins a refresh that is already running instead of starting another", async () => {
    let release: (feeds: never[]) => void = () => {};
    vi.mocked(storage.getAllRssFeeds).mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      })
    );

    const first = rssService.refreshFeeds();
    const second = rssService.refreshFeeds();
    release([]);
    await Promise.all([first, second]);

    expect(storage.getAllRssFeeds).toHaveBeenCalledTimes(1);

    vi.mocked(storage.getAllRssFeeds).mockResolvedValueOnce([]);
    await rssService.refreshFeeds();
    expect(storage.getAllRssFeeds).toHaveBeenCalledTimes(2);
  });

  it("runs a single-feed refresh only after a full refresh already running", async () => {
    let release: (feeds: never[]) => void = () => {};
    vi.mocked(storage.getAllRssFeeds).mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      })
    );
    vi.mocked(storage.updateRssFeed).mockResolvedValue(
      undefined as unknown as import("../../shared/schema").RssFeed
    );
    const feed = {
      id: "feed-new",
      name: "New Feed",
      url: "http://test.com/new",
      enabled: true,
    } as import("../../shared/schema").RssFeed;

    const all = rssService.refreshFeeds();
    const single = rssService.refreshFeed(feed);
    await Promise.resolve();
    expect(mocks.safeFetch).not.toHaveBeenCalled();

    release([]);
    await Promise.all([all, single]);
    expect(mocks.safeFetch).toHaveBeenCalledTimes(1);
  });

  it("stores hoster links for a direct-download feed and fills in older items", async () => {
    const feed = {
      id: "feed-ddl",
      name: "DDL",
      url: "https://blog.example/feed",
      enabled: true,
      type: "custom",
      mapping: null,
      extractLinks: true,
    } as unknown as import("../../shared/schema").RssFeed;
    // Real-Debrid supports host.example; the blog's own links are dropped.
    mocks.safeFetch.mockImplementation(async (url: string) => {
      if (url.includes("real-debrid")) return { ok: true, json: async () => ["host.example"] };
      return { ok: true, text: vi.fn().mockResolvedValue("<xml></xml>") };
    });
    mocks.parseString.mockResolvedValue({
      items: [
        {
          title: "New",
          link: "https://blog.example/new",
          guid: "new",
          content: "https://host.example/a https://blog.example/new",
        },
        {
          title: "Old",
          link: "https://blog.example/old",
          guid: "old",
          content: "https://host.example/b",
        },
        {
          title: "Foreign",
          link: "https://blog.example/foreign",
          guid: "foreign",
          content: "https://host.example/c",
        },
      ],
    });
    vi.mocked(storage.getAllRssFeeds).mockResolvedValue([feed]);
    vi.mocked(storage.getRssFeedItemByGuid).mockImplementation(async (guid: string) =>
      guid === "old"
        ? ({
            id: "old-id",
            guid: "old",
            feedId: "feed-ddl",
            links: null,
          } as unknown as import("../../shared/schema").RssFeedItem)
        : guid === "foreign"
          ? ({
              id: "foreign-id",
              guid: "foreign",
              feedId: "another-feed",
              links: null,
            } as unknown as import("../../shared/schema").RssFeedItem)
          : undefined
    );
    vi.mocked(storage.addRssFeedItem).mockResolvedValue({
      id: "new-id",
    } as unknown as import("../../shared/schema").RssFeedItem);

    await rssService.refreshFeeds();

    expect(storage.addRssFeedItem).toHaveBeenCalledWith(
      expect.objectContaining({ guid: "new", links: ["https://host.example/a"] })
    );
    expect(storage.updateRssFeedItem).toHaveBeenCalledWith("old-id", {
      links: ["https://host.example/b"],
    });
    // A GUID shared with another feed's item is never filled in from this feed.
    expect(storage.updateRssFeedItem).not.toHaveBeenCalledWith("foreign-id", expect.anything());
  });
});
