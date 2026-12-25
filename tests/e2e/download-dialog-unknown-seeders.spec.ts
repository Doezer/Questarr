import { test, expect, type Page } from "@playwright/test";

// Torrent results with no seeder count (FitGirl, Hydra) show "unknown" instead of a red 0, and
// the minimum-seeders filter lets them through while still hiding a reported 0.

const GAME = {
  id: "unknown-seeders-game",
  title: "Demo Quest",
  status: "wanted",
  addedAt: new Date().toISOString(),
  platforms: ["PC"],
  genres: [],
  hidden: false,
};

const base = {
  link: "magnet:?xt=urn:btih:21E6994EC05175DD0B48AED6F64ED7F63C75ED57",
  pubDate: new Date(Date.now() - 3 * 86_400_000).toUTCString(),
  size: 12_000_000_000,
  downloadType: "torrent",
};

const RESULTS = [
  {
    ...base,
    title: "Demo.Quest-GROUP",
    guid: "g1",
    seeders: 120,
    leechers: 4,
    indexerName: "Demo Indexer",
    indexerId: "demo",
  },
  {
    ...base,
    title: "Demo.Quest-DEAD",
    guid: "g2",
    seeders: 0,
    leechers: 0,
    indexerName: "Demo Indexer",
    indexerId: "demo",
  },
  {
    ...base,
    title: "Demo Quest [FitGirl Repack]",
    guid: "g3",
    indexerName: "FitGirl Repacks",
    indexerId: "fitgirl",
  },
];

async function stubApis(page: Page) {
  await page.route("/api/games*", (route) => route.fulfill({ json: [GAME] }));
  await page.route(`/api/games/${GAME.id}`, (route) => route.fulfill({ json: GAME }));
  await page.route(`/api/games/${GAME.id}/downloads`, (route) => route.fulfill({ json: [] }));
  await page.route("/api/search?*", (route) =>
    route.fulfill({ json: { items: RESULTS, total: RESULTS.length, offset: 0 } })
  );
  await page.route("/api/downloaders/enabled", (route) =>
    route.fulfill({
      json: [{ id: "qbit", name: "qBittorrent", type: "qbittorrent", enabled: true }],
    })
  );
}

test.describe("Download dialog unknown seeders", () => {
  for (const [name, size] of [
    ["desktop", { width: 1400, height: 900 }],
    ["mobile", { width: 390, height: 844 }],
  ] as const) {
    test(`shows unknown instead of 0 (${name})`, async ({ page }, testInfo) => {
      await stubApis(page);
      await page.setViewportSize(size);
      await page.goto(`/games/${GAME.id}`);
      await page.getByTestId("button-download-game").click();

      const dialog = page.getByRole("dialog");
      await expect(dialog.getByText("Demo Quest [FitGirl Repack]")).toBeVisible({
        timeout: 15_000,
      });
      const fitgirl = dialog.locator("div.group\\/row", { hasText: "FitGirl Repack" });
      if (name === "mobile") {
        await expect(dialog.getByText("Seeds unknown")).toBeVisible();
        await expect(dialog.getByText("0 seeds", { exact: true })).toBeVisible();
      } else {
        await expect(fitgirl.getByLabel("Seeders unknown")).toBeVisible();
      }
      await page.screenshot({ path: testInfo.outputPath(`unknown-seeders-${name}.png`) });
    });
  }
});
