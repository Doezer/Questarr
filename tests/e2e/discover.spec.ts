import { randomBytes } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { connectFakes, createCleanup, startFakeIndexer, startFakeQbittorrent } from "./fakes";
import { apiSend, seedGame, uniqueId, uniqueWord, apiDelete } from "./helpers";

// IGDB is the outside service here and stays stubbed. Everything Questarr does with the result
// (the library, hiding, ratings, searching, blacklisting, sending to a client) runs for real.

interface LibraryGame {
  id: string;
  igdbId: number;
  hidden: boolean;
  userRating: number | null;
}

/** A game as IGDB returns it for a Discover card, before it is in the library. */
function igdbGame(igdbId: number, title: string) {
  return {
    id: `igdb-${igdbId}`,
    igdbId,
    title,
    status: "wanted",
    platforms: ["PC"],
    genres: [],
    hidden: false,
    coverUrl: "",
    userRating: null,
    addedAt: new Date().toISOString(),
  };
}

async function stubIgdb(page: Page, game: ReturnType<typeof igdbGame>) {
  await page.route("/api/igdb/**", (route) => {
    const url = route.request().url();
    if (/\/api\/igdb\/game\//.test(url)) return route.fulfill({ json: game });
    return route.fulfill({ json: /genres|platforms/.test(url) ? [] : [game] });
  });
}

async function libraryEntry(page: Page, igdbId: number): Promise<LibraryGame | undefined> {
  const response = await page.request.get("/api/games?includeHidden=true");
  return ((await response.json()) as LibraryGame[]).find((g) => g.igdbId === igdbId);
}

async function removeFromLibrary(page: Page, igdbId: number) {
  const entry = await libraryEntry(page, igdbId);
  if (entry) await apiDelete(page, `/api/games/${entry.id}`);
}

test.describe("Discover journey", () => {
  // Inherits authenticated state from 'setup' project

  test("should open the Discover page and display the heading", async ({ page }) => {
    await page.goto("/discover");

    await expect(page.getByRole("heading", { name: /Discover/i })).toBeVisible();
  });
});

test.describe("Discover details release actions", () => {
  for (const scenario of ["download", "existing", "blacklist", "send"] as const) {
    test(`uses a library record for ${scenario}`, async ({ page }) => {
      const word = uniqueWord();
      const igdbId = uniqueId();
      const game = igdbGame(igdbId, `Release Quest ${word}`);
      const releaseTitle = `Release.Quest.${word}-GROUP`;
      const cleanup = createCleanup();
      try {
        const indexer = await startFakeIndexer(word, [
          {
            title: releaseTitle,
            link: `magnet:?xt=urn:btih:${randomBytes(20).toString("hex")}`,
            seeders: 50,
            size: 1024 * 1024 * 1024,
            ageDays: 2,
          },
        ]);
        cleanup.defer(() => indexer.close());
        const first = await startFakeQbittorrent();
        cleanup.defer(() => first.close());
        const second = await startFakeQbittorrent();
        cleanup.defer(() => second.close());
        await page.goto("/");
        cleanup.defer(() => removeFromLibrary(page, igdbId));
        cleanup.defer(
          await connectFakes(page, {
            indexer,
            qbittorrent: first,
            name: `First torrent client ${word}`,
            priority: 1,
          })
        );
        cleanup.defer(
          await connectFakes(page, {
            qbittorrent: second,
            name: `Second torrent client ${word}`,
            priority: 2,
          })
        );
        await stubIgdb(page, game);
        // "existing": the game is already in the library when the user starts a download.
        if (scenario === "existing") {
          await seedGame(page, { title: game.title, igdbId });
        }

        await page.goto("/discover");
        await page.getByTestId(`card-game-${game.id}`).first().click();
        await expect(page).toHaveURL(/\/games\/igdb-/);
        await page.getByTestId("button-download-game").click();
        const dialog = page.getByRole("dialog").last();
        await expect(dialog.getByText(releaseTitle, { exact: true })).toBeVisible();

        if (scenario === "blacklist") {
          await dialog.getByRole("button", { name: "More options" }).click();
          await page.getByRole("menuitem", { name: "Blacklist release" }).click();
          await expect(dialog.getByText(releaseTitle, { exact: true })).not.toBeVisible();
        } else if (scenario === "send") {
          await dialog.getByRole("button", { name: "More options" }).click();
          // Use the submenu's keyboard navigation inside the nested details dialog.
          await page.getByRole("menuitem", { name: "Send to downloader" }).hover();
          const target = page.getByRole("menuitem", { name: `Second torrent client ${word}` });
          await expect(target).toBeVisible();
          await target.press("Enter");
          await expect(
            page.getByText(`Download sent to Second torrent client ${word}`, { exact: true })
          ).toBeVisible();
        } else {
          await dialog
            .getByRole("button", { name: `Download Release Quest ${word}-GROUP`, exact: true })
            .click();
        }

        // The first action put the game in the library exactly once.
        const entry = await expect
          .poll(async () => libraryEntry(page, igdbId))
          .toBeTruthy()
          .then(() => libraryEntry(page, igdbId));
        const libraryId = entry!.id;
        if (scenario === "blacklist") {
          await expect
            .poll(async () => {
              const response = await page.request.get(`/api/games/${libraryId}/blacklist`);
              return response.ok() ? JSON.stringify(await response.json()) : "";
            })
            .toContain(releaseTitle);
        } else if (scenario === "send") {
          // Sending to a chosen client goes to that client only, and is not tracked.
          await expect.poll(() => second.added.length).toBe(1);
          expect(first.added).toHaveLength(0);
        } else {
          // The grab is tracked against the library record.
          await expect
            .poll(async () => {
              const response = await page.request.get(`/api/games/${libraryId}/downloads`);
              return ((await response.json()) as { downloadTitle: string }[]).map(
                (d) => d.downloadTitle
              );
            })
            .toContain(releaseTitle);
        }
      } finally {
        await cleanup.run();
      }
    });
  }
});

test.describe("Discover details library actions", () => {
  for (const scenario of [
    "hide-new",
    "hide-existing",
    "rating",
    "rating-filter",
    "remove",
  ] as const) {
    test(`refreshes the library identity for ${scenario}`, async ({ page }, testInfo) => {
      const igdbId = uniqueId();
      const game = igdbGame(igdbId, `Discovery Actions Quest ${uniqueWord()}`);
      await page.addInitScript((hideWanted) => {
        localStorage.setItem("discoverHideOwned", "false");
        localStorage.setItem("discoverHideWanted", JSON.stringify(hideWanted));
      }, scenario === "rating-filter");
      await page.goto("/");
      await stubIgdb(page, game);
      // Cleanup is registered before seeding, so a failed seed cannot leave a library record behind.
      const cleanup = createCleanup();
      cleanup.defer(() => removeFromLibrary(page, igdbId));
      if (scenario === "hide-existing" || scenario === "remove") {
        await seedGame(page, { title: game.title, igdbId });
      }
      try {
        await page.goto("/discover");
        await page.getByTestId(`card-game-${game.id}`).first().click();
        await expect(page).toHaveURL(/\/games\/igdb-/);
        const details = page.getByTestId(`page-game-details-${game.id}`);

        if (scenario.startsWith("hide")) {
          await details.getByRole("button", { name: "Hide", exact: true }).click();
          await expect(page).toHaveURL(/\/discover/);
          await expect(page.getByTestId(`card-game-${game.id}`)).toHaveCount(0);
          await expect.poll(async () => (await libraryEntry(page, igdbId))?.hidden).toBe(true);
        } else if (scenario.startsWith("rating")) {
          await expect(details.getByRole("button", { name: "Remove", exact: true })).toHaveCount(0);
          await details.getByRole("button", { name: "Rate 4 out of 5" }).click();
          if (scenario === "rating-filter") {
            // Hide wanted was already enabled: adding via rating must refresh the carousel.
            await expect(page.getByTestId(`card-game-${game.id}`)).toHaveCount(0);
          } else {
            await expect(
              details.getByRole("button", { name: "Remove", exact: true })
            ).toBeVisible();
            await page.screenshot({ path: testInfo.outputPath("discover-rating.png") });
          }
          await expect.poll(async () => (await libraryEntry(page, igdbId))?.userRating).toBe(8);
        } else {
          await details.getByRole("button", { name: "Remove", exact: true }).click();
          await page
            .getByRole("alertdialog")
            .getByRole("button", { name: "Remove", exact: true })
            .click();
          await expect(page).toHaveURL(/\/discover/);
          await expect(page.getByTestId(`card-game-${game.id}`).first()).toBeVisible();
          await expect.poll(async () => libraryEntry(page, igdbId)).toBeUndefined();
        }
      } finally {
        await cleanup.run();
      }
    });
  }
});
