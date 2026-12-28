import { test, expect, type Page } from "@playwright/test";
import {
  connectFakes,
  createCleanup,
  startFakeIndexer,
  startFakeQbittorrent,
  type FakeRelease,
} from "./fakes";
import { apiSend, seedGame, uniqueId, uniqueWord, removeLibraryGame } from "./helpers";

// The download dialog marks releases already grabbed for the game and releases newer than the
// installed version. Questarr runs for real: the game, its installed version, the grabs and the
// tracked downloads are real records. Only the indexer and the torrent client are fakes.

const HASH = "21E6994EC05175DD0B48AED6F64ED7F63C75ED57";
const OTHER_HASH = "0123456789ABCDEF0123456789ABCDEF01234567";

function releases(word: string): FakeRelease[] {
  const make = (title: string, link?: string): FakeRelease => ({
    title,
    link,
    seeders: 120,
    leechers: 4,
    ageDays: 30,
  });
  return [
    make(`Harbor.Quest.${word}.v1.6-GROUP`),
    make(`Harbor.Quest.${word}.v1.5-GROUP`, `magnet:?xt=urn:btih:${HASH}&dn=Harbor.Quest`),
    make(`Harbor.Quest.${word}.Update.v1.4-GROUP`),
    make(`Harbor.Quest.${word}.Update.v1.6-GROUP`),
    make(`Harbor.Quest.${word}.v1.5.Hotfix.Update-GROUP`),
    make(`Harbor.Quest.${word}.Update.v1.6.1-OTHER`, `magnet:?xt=urn:btih:${OTHER_HASH}`),
  ];
}

async function grab(page: Page, gameId: string, title: string, hash: string) {
  const response = await apiSend(page, "POST", "/api/downloads", {
    url: `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(title)}`,
    title,
    gameId,
    downloadType: "torrent",
  });
  expect(response.ok(), await response.text()).toBe(true);
}

function row(page: Page, title: string) {
  return page.getByRole("dialog").locator("div.group\\/row", { hasText: title });
}

test.describe("Download dialog release markers", () => {
  test("marks grabbed releases and releases newer than the installed version", async ({
    page,
  }, testInfo) => {
    await page.goto("/");
    const word = uniqueWord();
    const igdbId = uniqueId();
    const cleanup = createCleanup();
    cleanup.defer(() => removeLibraryGame(page, igdbId, `Harbor Quest ${word}`));
    try {
      const game = await seedGame(page, {
        title: `Harbor Quest ${word}`,
        igdbId,
        status: "owned",
      });
      const indexer = await startFakeIndexer(word, releases(word));
      cleanup.defer(() => indexer.close());
      const qbittorrent = await startFakeQbittorrent();
      cleanup.defer(() => qbittorrent.close());
      cleanup.defer(await connectFakes(page, { indexer, qbittorrent }));
      expect(
        (
          await apiSend(page, "PATCH", `/api/games/${game.id}/installed-version`, {
            installedVersion: "v1.5",
          })
        ).ok()
      ).toBe(true);
      // Grabbed through Questarr, so the tracked downloads come from its own endpoint: one
      // under a different title than the search result (matched by hash), one matched by title.
      await grab(page, game.id, `Harbor Quest ${word} v1.5`, HASH);
      await grab(page, game.id, `Harbor.Quest.${word}.Update.v1.6.1-OTHER`, OTHER_HASH);
      await page.setViewportSize({ width: 1400, height: 1000 });

      await page.goto(`/games/${game.id}`);
      await page.getByTestId("button-download-game").click();

      const dialog = page.getByRole("dialog");
      await expect(dialog.getByText(`Harbor.Quest.${word}.v1.6-GROUP`)).toBeVisible({
        timeout: 15_000,
      });

      const at = (suffix: string) => row(page, `Harbor.Quest.${word}.${suffix}`);
      await expect(at("v1.6-GROUP")).toContainText("Newer");
      await expect(at("v1.5-GROUP")).toContainText("Downloading");
      await expect(at("v1.5-GROUP")).not.toContainText("Newer");
      await expect(at("Update.v1.4-GROUP")).not.toContainText("Newer");
      await expect(at("Update.v1.6-GROUP")).toContainText("Newer");
      await expect(at("v1.5.Hotfix.Update-GROUP")).toContainText("Maybe newer");
      await expect(at("Update.v1.6.1-OTHER")).toContainText("Downloading");

      await page.screenshot({ path: testInfo.outputPath("download-dialog-markers.png") });
    } finally {
      await cleanup.run();
    }
  });
});
