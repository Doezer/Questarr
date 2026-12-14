import { test, expect, type Page } from "@playwright/test";

// The download dialog marks releases already grabbed for the game and releases newer than the
// installed version. Library, search results and tracked downloads are stubbed.

const GAME = {
  id: "marker-game",
  title: "Demo Quest",
  status: "owned",
  installedVersion: "v1.5",
  addedAt: new Date().toISOString(),
  platforms: ["PC"],
  genres: [],
  hidden: false,
};

const HASH = "21E6994EC05175DD0B48AED6F64ED7F63C75ED57";
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toUTCString();

function release(title: string, extra: Record<string, unknown> = {}) {
  return {
    title,
    link: `https://indexer.example/download/${encodeURIComponent(title)}.torrent`,
    guid: `guid-${title}`,
    pubDate: daysAgo(30),
    size: 12_000_000_000,
    seeders: 120,
    leechers: 4,
    indexerName: "Demo Indexer",
    indexerId: "demo-indexer",
    downloadType: "torrent",
    ...extra,
  };
}

const RESULTS = [
  release("Demo.Quest.v1.6-GROUP"),
  release("Demo.Quest.v1.5-GROUP", { link: `magnet:?xt=urn:btih:${HASH}&dn=Demo.Quest` }),
  release("Demo.Quest.Update.v1.4-GROUP"),
  release("Demo.Quest.Update.v1.6-GROUP"),
  release("Demo.Quest.v1.5.Hotfix.Update-GROUP"),
  release("Demo.Quest.Update.v1.6.1-OTHER"),
];

const TRACKED = [
  // matched by hash, under a different title than the search result
  {
    id: "d1",
    gameId: GAME.id,
    downloadTitle: "Demo Quest v1.5",
    downloadHash: HASH,
    status: "imported",
    downloadType: "torrent",
  },
  // matched by title
  {
    id: "d2",
    gameId: GAME.id,
    downloadTitle: "Demo.Quest.Update.v1.6.1-OTHER",
    downloadHash: "abc",
    status: "downloading",
    downloadType: "torrent",
  },
];

async function stubApis(page: Page) {
  await page.route("/api/games*", (route) => route.fulfill({ json: [GAME] }));
  await page.route(`/api/games/${GAME.id}`, (route) => route.fulfill({ json: GAME }));
  await page.route(`/api/games/${GAME.id}/downloads`, (route) => route.fulfill({ json: TRACKED }));
  await page.route("/api/search?*", (route) =>
    route.fulfill({ json: { items: RESULTS, total: RESULTS.length, offset: 0 } })
  );
  await page.route("/api/downloaders/enabled", (route) =>
    route.fulfill({
      json: [{ id: "qbit", name: "qBittorrent", type: "qbittorrent", enabled: true }],
    })
  );
}

function row(page: Page, title: string) {
  return page.getByRole("dialog").locator("div.group\\/row", { hasText: title });
}

test.describe("Download dialog release markers", () => {
  test("marks grabbed releases and releases newer than the installed version", async ({
    page,
  }, testInfo) => {
    await stubApis(page);
    await page.setViewportSize({ width: 1400, height: 1000 });

    await page.goto(`/games/${GAME.id}`);
    await page.getByTestId("button-download-game").click();

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Demo.Quest.v1.6-GROUP")).toBeVisible({ timeout: 15_000 });

    await expect(row(page, "Demo.Quest.v1.6-GROUP")).toContainText("Newer");
    await expect(row(page, "Demo.Quest.v1.5-GROUP")).toContainText("Downloaded");
    await expect(row(page, "Demo.Quest.v1.5-GROUP")).not.toContainText("Newer");
    await expect(row(page, "Demo.Quest.Update.v1.4-GROUP")).not.toContainText("Newer");
    await expect(row(page, "Demo.Quest.Update.v1.6-GROUP")).toContainText("Newer");
    await expect(row(page, "Demo.Quest.v1.5.Hotfix.Update-GROUP")).toContainText("Maybe newer");
    await expect(row(page, "Demo.Quest.Update.v1.6.1-OTHER")).toContainText("Downloading");

    await page.screenshot({ path: testInfo.outputPath("download-dialog-markers.png") });
  });
});
