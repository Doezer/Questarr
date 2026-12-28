import { test, expect, type Page } from "@playwright/test";
import { uniqueId } from "./helpers";

async function openManualForm(page: Page, query: string) {
  await expect(page.getByRole("heading", { name: /My Library/i })).toBeVisible();
  await page.getByTestId("button-add-game").click();
  await page.getByTestId("input-game-search").fill(query);
  await page.getByTestId("button-add-manually").click();
}

test.describe("Add a game that is not on IGDB", () => {
  test("adds a manual game, finds it in the library, and blocks a duplicate", async ({ page }) => {
    const title = `Manual Only Game ${uniqueId()}`;
    await page.goto("/");

    await openManualForm(page, title);

    await expect(
      page.getByTestId("form-manual-game").getByRole("heading", { name: "Add game manually" })
    ).toBeVisible();
    await page.getByTestId("button-manual-add").click();

    await expect(page.getByTestId("form-manual-game")).toBeHidden();
    await page.reload();
    await expect(page.getByText(title).first()).toBeVisible();

    // The same title again is refused inline.
    await openManualForm(page, title);
    await page.getByTestId("button-manual-add").click();
    await expect(page.getByTestId("text-manual-duplicate")).toBeVisible();
  });
});
