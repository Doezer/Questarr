import { test, expect } from "@playwright/test";
import { createCleanup } from "./fakes";
import { apiSend, seedGame, uniqueId, uniqueWord, apiDelete } from "./helpers";

test.describe("Game Details", () => {
  // Inherits authenticated state from 'setup' project. The game is a real library record.

  test("should view game details", async ({ page }) => {
    await page.goto("/");
    const title = `Cyberpunk ${uniqueWord()}`;
    const game = await seedGame(page, { title, igdbId: uniqueId() });
    const cleanup = createCleanup();
    cleanup.defer(() => apiDelete(page, `/api/games/${game.id}`));
    try {
      await page.reload();

      // Look for the game card using test ID for better stability
      const card = page.getByTestId(`card-game-${game.id}`);
      await expect(card).toBeVisible();

      // The whole card opens the game's own page
      await card.click();
      await expect(page).toHaveURL(new RegExp(`/games/${game.id}$`));
      await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
      await expect(page.getByRole("navigation", { name: "Game sections" })).toBeVisible();

      // Back returns to the library
      await page.getByTestId("button-back").click();
      await expect(page).not.toHaveURL(/\/games\//);
    } finally {
      await cleanup.run();
    }
  });

  test("opens a game directly from its URL, as in a new tab", async ({ page }) => {
    await page.goto("/");
    const title = `Cyberpunk ${uniqueWord()}`;
    const game = await seedGame(page, { title, igdbId: uniqueId() });
    const cleanup = createCleanup();
    cleanup.defer(() => apiDelete(page, `/api/games/${game.id}`));
    try {
      await page.goto(`/games/${game.id}`);
      await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
      await expect(page).toHaveTitle(new RegExp(title));
    } finally {
      await cleanup.run();
    }
  });
});
