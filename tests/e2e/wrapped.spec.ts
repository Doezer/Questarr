import { test, expect } from "@playwright/test";
import { apiSend, seedGame, uniqueId } from "./helpers";

test.describe("Questarr Wrapped", () => {
  test("recaps the year from play time and walks through the cards", async ({ page }) => {
    const id = uniqueId();
    const title = `Wrapped Quest ${id}`;
    await page.goto("/");
    const game = await seedGame(page, { title, igdbId: id, status: "playing" });
    const added = await apiSend(page, "POST", `/api/games/${game.id}/play-sessions`, {
      startedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
      durationMinutes: 90,
    });
    expect(added.ok()).toBe(true);

    await page.goto("/stats");
    await page.getByRole("link", { name: "Your year" }).click();
    await expect(page).toHaveURL(/\/wrapped$/);

    // January shows the previous year by default, so pick the current one explicitly.
    await page.getByLabel("Year").selectOption(String(new Date().getFullYear()));
    const card = page.getByTestId("wrapped-card");
    await expect(card).toContainText("in gaming");
    await page.getByRole("button", { name: "Next card" }).click();
    await expect(card).toContainText("1h 30m");
    await page.getByRole("button", { name: "Next card" }).click();
    await expect(card).toContainText(title);
    await expect(page.getByRole("button", { name: "Save this card as image" })).toBeVisible();

    expect((await apiSend(page, "DELETE", `/api/games/${game.id}`)).ok()).toBe(true);
  });
});
