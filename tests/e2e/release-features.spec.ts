import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, expect } from "@playwright/test";
import { createCleanup } from "./fakes";
import {
  apiSend,
  patchUserSettings,
  openSettingsSection,
  openSettingsRow,
  seedGame,
  uniqueId,
  uniqueWord,
  apiDelete,
  removeLibraryGame,
} from "./helpers";

test.describe("v1.5 release feature journeys", () => {
  test.describe.configure({ mode: "serial" });

  test("shows persisted DLC and expansion metadata in game details", async ({ page }) => {
    await page.goto("/");
    const title = `Base Quest ${uniqueWord()}`;
    const igdbId = uniqueId();
    const cleanup = createCleanup();
    cleanup.defer(() => removeLibraryGame(page, igdbId, title));
    try {
      const game = await seedGame(page, {
        title,
        igdbId,
        status: "owned",
        extra: {
          expansions: [
            {
              id: 42,
              name: "Base Quest: Winter Expansion",
              coverUrl: "",
              releaseDate: "2025-02-01",
              category: "dlc",
              igdbUrl: "https://www.igdb.com/games/base-quest-winter",
            },
          ],
        },
      });
      await page.reload();
      await page.getByTestId(`card-game-${game.id}`).click();
      await expect(page).toHaveURL(new RegExp(`/games/${game.id}$`));
      const expansion = page.getByTestId("dlc-42");
      await expect(expansion).toBeVisible();
      await expect(expansion).toContainText("Base Quest: Winter Expansion");
      await expect(expansion).toContainText("2025");
      await expect(expansion).toContainText("DLC");
      await expect(expansion).toHaveAttribute(
        "href",
        "https://www.igdb.com/games/base-quest-winter"
      );
    } finally {
      await cleanup.run();
    }
  });

  test("saves platform preference and content filters", async ({ page }) => {
    const initialResponse = await page.request.get("/api/settings");
    expect(initialResponse.ok()).toBe(true);
    const initialSettings = (await initialResponse.json()) as {
      hideAdultContent: boolean;
      hideAgeRestrictedContent: boolean;
      preferredPlatform: string | null;
    };

    try {
      await page.goto("/settings");
      // Content filters are on Appearance; platform preference is on Discovery & Downloads.
      await openSettingsSection(page, "General");
      await openSettingsRow(page, "Content filtering");

      const adultFilter = page.getByLabel("Hide erotic content");
      if (await adultFilter.isChecked()) await adultFilter.click();
      const ageFilter = page.getByLabel("Hide age-restricted content");
      if (await ageFilter.isChecked()) await ageFilter.click();
      await page.getByRole("button", { name: "Save Content Filtering" }).click();
      await expect(
        page.getByText("Content filtering preferences have been saved.", { exact: true })
      ).toBeVisible();

      const settingsAfterFilters = await page.request.get("/api/settings");
      expect(await settingsAfterFilters.json()).toMatchObject({
        hideAdultContent: false,
        hideAgeRestrictedContent: false,
      });

      await openSettingsSection(page, "Search & Downloads");
      await openSettingsRow(page, "Auto-search");
      await page.getByLabel("Preferred Platform").click();
      await page.getByRole("option", { name: "PS5", exact: true }).click();
      await page.getByRole("button", { name: "Save Auto-Search" }).click();
      await expect(
        page.getByText("Your auto-search preferences have been saved.", { exact: true })
      ).toBeVisible();

      const settingsAfterPlatform = await page.request.get("/api/settings");
      expect((await settingsAfterPlatform.json()).preferredPlatform).toBe("PS5");
    } finally {
      await patchUserSettings(page, {
        hideAdultContent: initialSettings.hideAdultContent,
        hideAgeRestrictedContent: initialSettings.hideAgeRestrictedContent,
        preferredPlatform: initialSettings.preferredPlatform,
      });
    }
  });

  test("links an orphaned download to a library game", async ({ page }) => {
    let linked = false;
    await page.route("/api/imports/pending", async (route) => {
      await route.fulfill({
        json: linked
          ? []
          : [
              {
                id: "orphaned-download",
                gameTitle: "Missing Game",
                downloadTitle: "Missing.Game.Release",
                status: "game_link_required",
                createdAt: new Date().toISOString(),
                errorMessage: "The original game was removed.",
              },
            ],
      });
    });
    await page.route("/api/games?*", async (route) => {
      await route.fulfill({
        json: [
          {
            id: "replacement-game",
            title: "Replacement Game",
            platforms: [],
            genres: [],
            hidden: false,
          },
        ],
      });
    });
    await page.route("/api/imports/orphaned-download/link", async (route) => {
      expect(route.request().postDataJSON()).toEqual({ gameId: "replacement-game" });
      linked = true;
      await route.fulfill({ json: { success: true } });
    });

    await page.goto("/");
    await page.getByRole("button", { name: "Link Game" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Replacement Game" }).click();
    await dialog.getByRole("button", { name: "Link Game" }).click();
    await expect(page.getByText("Game Linked", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Link Game" })).toHaveCount(0);
  });

  test("adds a root folder and starts its scan", async ({ page }) => {
    // A real, empty folder: Questarr checks that it exists and scans it for real.
    const folder = mkdtempSync(path.join(os.tmpdir(), "questarr-e2e-library-"));
    const label = `E2E library ${uniqueWord()}`;
    try {
      await page.goto("/library-import");
      await page.getByRole("button", { name: "Add Folder" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Path").fill(folder);
      await dialog.getByLabel("Label (optional)").fill(label);
      await dialog.getByRole("button", { name: "Add Root Folder" }).click();
      await expect(page.getByText("Root Folder Added", { exact: true })).toBeVisible();
      await expect(page.getByRole("table").getByText(folder, { exact: true })).toBeVisible();
      await page.getByRole("button", { name: `Scan ${folder}` }).click();
      await expect(page.getByText("Scan Started", { exact: true })).toBeVisible();
    } finally {
      const cleanup = createCleanup();
      cleanup.defer(() => rmSync(folder, { recursive: true, force: true }));
      cleanup.defer(async () => {
        const folders = (await (await page.request.get("/api/root-folders")).json()) as {
          id: string;
          path: string;
        }[];
        for (const row of folders.filter((f) => f.path === folder)) {
          // Let this folder's scan finish before it is deleted, but delete it either way.
          try {
            await expect
              .poll(async () => {
                const status = (await (
                  await page.request.get("/api/library/scan/status")
                ).json()) as {
                  rootFolderId: string;
                  status: string;
                }[];
                return status.some(
                  (s) => s.rootFolderId === row.id && ["queued", "running"].includes(s.status)
                );
              })
              .toBe(false);
          } finally {
            await apiDelete(page, `/api/root-folders/${row.id}`);
          }
        }
      });
      await cleanup.run();
    }
  });
});
