import { test, expect } from "@playwright/test";
import { apiSend, seedGame, uniqueId } from "./helpers";

test.describe("Questarr Wrapped", () => {
  test("recaps a past year from play time and walks through the cards", async ({ page }) => {
    const id = uniqueId();
    const title = `Wrapped Quest ${id}`;
    // A fixed day in a past year keeps the test stable around New Year, and the per-game figure
    // below does not depend on other tests adding sessions to the shared account.
    const year = new Date().getFullYear() - 1;
    // Cards auto-advance like a story; manual taps keep the walk-through deterministic.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    const game = await seedGame(page, { title, igdbId: id, status: "playing" });
    const added = await apiSend(page, "POST", `/api/games/${game.id}/play-sessions`, {
      startedAt: `${year}-06-15T12:00:00.000Z`,
      durationMinutes: 90,
    });
    expect(added.ok()).toBe(true);

    await page.goto("/stats");
    await page.getByRole("link", { name: "Your year" }).click();
    await expect(page).toHaveURL(/\/wrapped$/);

    await page.getByLabel("Year").selectOption(String(year));
    const card = page.getByTestId("wrapped-card");
    await expect(card).toContainText("in gaming");
    await page.getByRole("button", { name: "Next card" }).click();
    await expect(card).toContainText("You played for");
    await page.getByRole("button", { name: "Next card" }).click();
    await expect(card).toContainText(title);
    await expect(card).toContainText("1h 30m");
    await expect(page.getByRole("button", { name: "Save this card as image" })).toBeVisible();

    expect((await apiSend(page, "DELETE", `/api/games/${game.id}`)).ok()).toBe(true);
  });
});
