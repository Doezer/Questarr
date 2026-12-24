import { test, expect } from "@playwright/test";

const items = [
  ["Zelda.Link.Awakening.NSW.NSP-GRP", "2026-12-01"],
  ["Zelda.Link.Awakening.NSW.XCI-GRP", "2026-12-02"],
  ["Zelda.Link.Awakening.PC-REPACK", "2026-12-03"],
].map(([title, pubDate], i) => ({
  title,
  link: `magnet:?xt=urn:btih:${i}`,
  pubDate,
  guid: `g${i}`,
  indexerName: "Mock",
  size: 3_000_000_000,
}));

test("search page filters results by title terms", async ({ page }) => {
  await page.route("**/api/search?**", (route) =>
    route.fulfill({ json: { items, total: items.length, offset: 0 } })
  );
  await page.goto("/search");
  await page.getByRole("textbox").first().fill("zelda");
  await expect(page.getByTestId("text-search-results-count")).toContainText("3 results");

  await page.getByTestId("button-toggle-filters").click();
  await page.getByTestId("input-title-contains").fill("nsp");
  await expect(page.getByText("Zelda.Link.Awakening.NSW.NSP-GRP")).toBeVisible();
  await expect(page.getByText("Zelda.Link.Awakening.NSW.XCI-GRP")).toHaveCount(0);
  await expect(page.getByText("Zelda.Link.Awakening.PC-REPACK")).toHaveCount(0);
  if (process.env.SHOT_DIR) {
    await page.screenshot({ path: `${process.env.SHOT_DIR}/title-filter.png`, fullPage: true });
  }

  await page.getByTestId("button-clear-dates").click();
  await expect(page.getByText("Zelda.Link.Awakening.PC-REPACK")).toBeVisible();
});
