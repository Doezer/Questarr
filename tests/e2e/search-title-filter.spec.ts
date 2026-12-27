import { test, expect } from "@playwright/test";
import { connectFakes, createCleanup, startFakeIndexer, type FakeRelease } from "./fakes";
import { uniqueWord } from "./helpers";

// The search runs through Questarr's own /api/search; only the indexer behind it is a fake.
test("search page filters results by title terms", async ({ page }) => {
  const word = uniqueWord();
  const releases: FakeRelease[] = [
    {
      title: `Zelda.${word}.Link.Awakening.NSW.NSP-GRP`,
      link: "magnet:?xt=urn:btih:" + "1".repeat(40),
      ageDays: 3,
    },
    {
      title: `Zelda.${word}.Link.Awakening.NSW.XCI-GRP`,
      link: "magnet:?xt=urn:btih:" + "2".repeat(40),
      ageDays: 2,
    },
    {
      title: `Zelda.${word}.Link.Awakening.PC-REPACK`,
      link: "magnet:?xt=urn:btih:" + "3".repeat(40),
      ageDays: 1,
    },
  ];
  const cleanup = createCleanup();
  try {
    const indexer = await startFakeIndexer(word, releases);
    cleanup.defer(() => indexer.close());
    await page.goto("/");
    cleanup.defer(await connectFakes(page, { indexer }));
    await page.goto("/search");
    await page.getByRole("textbox").first().fill(`zelda ${word}`);
    await expect(page.getByTestId("text-search-results-count")).toContainText("3 results");

    await page.getByTestId("button-toggle-filters").click();
    await page.getByTestId("input-title-contains").fill(".nsw.nsp-grp");
    await expect(page.getByText(releases[0]!.title)).toBeVisible();
    await expect(page.getByText(releases[1]!.title)).toHaveCount(0);
    await expect(page.getByText(releases[2]!.title)).toHaveCount(0);
    if (process.env.SHOT_DIR) {
      await page.screenshot({ path: `${process.env.SHOT_DIR}/title-filter.png`, fullPage: true });
    }

    await page.getByTestId("button-clear-dates").click();
    await expect(page.getByText(releases[2]!.title)).toBeVisible();
  } finally {
    await cleanup.run();
  }
});
