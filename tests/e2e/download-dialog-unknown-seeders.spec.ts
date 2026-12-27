import { test, expect } from "@playwright/test";
import {
  connectFakes,
  createCleanup,
  startFakeIndexer,
  startFakeQbittorrent,
  type FakeRelease,
} from "./fakes";
import { apiSend, seedGame, uniqueId, uniqueWord, removeLibraryGame } from "./helpers";

// Torrent results with no seeder count (FitGirl, Hydra) show "unknown" instead of a red 0, and
// the minimum-seeders filter lets them through while still hiding a reported 0.
// Questarr runs for real: the game, the indexer and the client are real records, and only the
// indexer and the torrent client themselves are fakes.

const MAGNET = "magnet:?xt=urn:btih:21E6994EC05175DD0B48AED6F64ED7F63C75ED57";
const results = (word: string): FakeRelease[] => [
  { title: `Harbor.Quest.${word}-GROUP`, link: MAGNET, seeders: 120, leechers: 4, ageDays: 3 },
  { title: `Harbor.Quest.${word}-DEAD`, link: MAGNET, seeders: 0, leechers: 0, ageDays: 3 },
  // No seeder count at all, as FitGirl and Hydra report it.
  { title: `Harbor Quest ${word} [FitGirl Repack]`, link: MAGNET, ageDays: 3 },
];

test.describe("Download dialog unknown seeders", () => {
  for (const [name, size] of [
    ["desktop", { width: 1400, height: 900 }],
    ["mobile", { width: 390, height: 844 }],
  ] as const) {
    test(`shows unknown instead of 0 (${name})`, async ({ page }, testInfo) => {
      await page.goto("/");
      const igdbId = uniqueId();
      const word = uniqueWord();
      const cleanup = createCleanup();
      cleanup.defer(() => removeLibraryGame(page, igdbId, `Harbor Quest ${word}`));
      try {
        const game = await seedGame(page, { title: `Harbor Quest ${word}`, igdbId });
        const indexer = await startFakeIndexer(word, results(word));
        cleanup.defer(() => indexer.close());
        const qbittorrent = await startFakeQbittorrent();
        cleanup.defer(() => qbittorrent.close());
        cleanup.defer(await connectFakes(page, { indexer, qbittorrent }));
        await page.setViewportSize(size);
        await page.goto(`/games/${game.id}`);
        await page.getByTestId("button-download-game").click();

        const dialog = page.getByRole("dialog");
        await expect(dialog.getByText(`Harbor Quest ${word} [FitGirl Repack]`)).toBeVisible({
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
      } finally {
        await cleanup.run();
      }
    });
  }
});
