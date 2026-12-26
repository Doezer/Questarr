import { expect, test } from "@playwright/test";
import { openSettingsSection, openSettingsRow } from "./helpers";
import type { ItchLibraryJobView } from "../../shared/itch-library";

test("saves an itch.io key, previews the library and follows the import job", async ({
  page,
}, testInfo) => {
  // itch.io is mocked at the browser boundary; server tests cover the import against real storage.
  const games = Array.from({ length: 6 }, (_, i) => ({
    itchGameId: i + 1,
    title: `Itch game ${i + 1}`,
  }));
  let configured = false;
  let job: ItchLibraryJobView | null = null;
  await page.route("**/api/itch", (route) => route.fulfill({ json: { configured } }));
  await page.route("**/api/itch/credentials", (route) => {
    configured = true;
    return route.fulfill({ json: { configured } });
  });
  await page.route("**/api/itch/library", (route) => route.fulfill({ json: { games } }));
  await page.route("**/api/itch/library/import/jobs/current", (route) =>
    route.fulfill({ json: { job } })
  );
  await page.route("**/api/itch/library/import/jobs", async (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({ gameIds: [1, 2, 3, 4, 5, 6] });
    job = {
      id: "itch-job",
      state: "completed",
      total: 6,
      processed: 6,
      added: 4,
      duplicates: 1,
      skipped: 1,
      failed: 0,
      canRetry: false,
      completedIds: [1, 2, 3, 4, 5],
      recentResults: [
        { itchGameId: 5, title: "Itch game 5", outcome: "duplicate" },
        { itchGameId: 6, title: "Itch game 6", outcome: "not_found" },
      ],
    };
    await route.fulfill({ status: 202, json: { job } });
  });
  await page.goto("/settings?tab=integrations");
  await openSettingsSection(page, "Connections");
  await openSettingsRow(page, "Library import");
  await page
    .getByRole("tablist", { name: "Library import sources" })
    .getByRole("tab", { name: "itch.io", exact: true })
    .click();
  const panel = page.getByRole("region", { name: "Import owned itch.io games" });
  await expect(panel.getByRole("button", { name: "Preview owned games" })).toBeDisabled();
  await panel.getByLabel("itch.io API key").fill("abcdefghijklmnopqrstuvwxyz");
  await panel.getByRole("button", { name: "Save key" }).click();
  await panel.getByRole("button", { name: "Preview owned games" }).click();
  await expect(panel.getByText("6 games on itch.io · 6 selected")).toBeVisible();
  await panel.getByRole("button", { name: "Import selected (6)" }).click();
  await expect(panel.getByText("Import complete")).toBeVisible();
  await expect(panel.getByText(/Added 4 · Already tracked 1 · Skipped 1/)).toBeVisible();
  await panel.screenshot({ path: testInfo.outputPath("itch-import.png") });
});
