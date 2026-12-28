import { test, expect } from "@playwright/test";
import { createCleanup } from "./fakes";
import {
  apiSend,
  openSettingsRow,
  openSettingsSection,
  patchUserSettings,
  seedGame,
  uniqueId,
  uniqueWord,
  removeLibraryGame,
} from "./helpers";

test.describe("Settings organization", () => {
  test("saves platform preferences from Appearance", async ({ page }) => {
    const response = await page.request.get("/api/settings");
    expect(response.ok()).toBe(true);
    const initial = (await response.json()) as { importPlatformIds: number[] | null };
    // IGDB is the outside service: only its platform list is stubbed. Saving is real.
    await page.route("/api/igdb/platforms", (route) =>
      route.fulfill({
        json: [
          { id: 6, name: "PC" },
          { id: 41, name: "Wii U" },
        ],
      })
    );
    try {
      await patchUserSettings(page, { importPlatformIds: [6] });
      await page.goto("/settings");
      await expect(page.getByRole("tab", { name: "Platforms", exact: true })).toHaveCount(0);
      await openSettingsSection(page, "General");
      await openSettingsRow(page, "Platforms");
      const platforms = page.getByText("Platforms", { exact: true }).locator("../../..");
      await expect(platforms.getByRole("checkbox", { name: "PC", exact: true })).toBeChecked();
      await platforms.getByRole("checkbox", { name: "Wii U", exact: true }).click();
      await platforms.getByRole("button", { name: "Save Changes", exact: true }).click();
      await expect
        .poll(
          async () => (await (await page.request.get("/api/settings")).json()).importPlatformIds
        )
        .toEqual([6, 41]);
      await page.reload();
      await openSettingsSection(page, "General");
      await openSettingsRow(page, "Platforms");
      await expect(page.getByRole("checkbox", { name: "Wii U", exact: true })).toBeChecked();
    } finally {
      await patchUserSettings(page, { importPlatformIds: initial.importPlatformIds });
    }
  });

  test("retries release loading and removes a release without saving term edits", async ({
    page,
  }, testInfo) => {
    const initial = (await (await page.request.get("/api/settings")).json()) as {
      releaseNameBlacklist: string[] | string | null;
    };
    await page.goto("/");
    const word = uniqueWord();
    const term = `unwanted${word.toLowerCase()}`;
    const releaseTitle = `Space.Quest.${word}-GROUP`;
    const savedTerms = () =>
      page.request
        .get("/api/settings")
        .then((r) => r.json())
        .then((s) => s.releaseNameBlacklist);
    // The saved list may come back as an array, a JSON string or a comma list, in any case.
    const normalized = (value: unknown): string[] => {
      let list: unknown = value;
      if (typeof list === "string") {
        try {
          list = JSON.parse(list);
        } catch {
          list = (list as string).split(",");
        }
      }
      return (Array.isArray(list) ? list : [])
        .map((t) => String(t).trim().toLowerCase())
        .filter(Boolean)
        .sort();
    };
    const cleanup = createCleanup();
    cleanup.defer(() =>
      patchUserSettings(page, { releaseNameBlacklist: initial.releaseNameBlacklist })
    );
    const igdbId = uniqueId();
    cleanup.defer(() => removeLibraryGame(page, igdbId, `Space Quest ${word}`));
    let termsBefore = "";
    // The only injected fault: the first read of the list fails, to exercise the retry button.
    let reads = 0;
    await page.route("/api/blacklist", (route) => {
      reads++;
      return reads === 1
        ? route.fulfill({ status: 500, json: { error: "Fixture failure" } })
        : route.fallback();
    });
    try {
      const game = await seedGame(page, { title: `Space Quest ${word}`, igdbId });
      const added = await apiSend(page, "POST", `/api/games/${game.id}/blacklist`, {
        releaseTitle,
        indexerName: "Test indexer",
      });
      expect(added.ok()).toBe(true);
      termsBefore = JSON.stringify(await savedTerms());
      await page.goto("/settings");
      await openSettingsSection(page, "Search & Downloads");
      await openSettingsRow(page, "Release name blacklist");
      await expect(page.getByText("Release Blacklist", { exact: true })).toBeVisible();
      await expect(page.getByText("Could not load blacklisted releases.")).toBeVisible();
      await expect(page.getByText("No blacklisted releases.")).toHaveCount(0);
      await page.getByRole("button", { name: "Retry", exact: true }).click();
      await expect(page.getByText(releaseTitle, { exact: true })).toBeVisible();
      await page.getByPlaceholder("e.g. HYPERVISOR, CAM, SAMPLE...").fill(term);
      await page.getByPlaceholder("e.g. HYPERVISOR, CAM, SAMPLE...").press("Enter");
      await page.getByText("Release Blacklist", { exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath("settings-release-blacklist.png") });
      await page.getByRole("button", { name: `Remove ${releaseTitle} from blacklist` }).click();
      await expect(page.getByText(releaseTitle, { exact: true })).toHaveCount(0);
      // Removing a release is real, and it did not save the pending term edit.
      expect(JSON.stringify(await savedTerms())).toBe(termsBefore);
      const remaining = (await (await page.request.get("/api/blacklist")).json()) as {
        releaseTitle: string;
      }[];
      expect(remaining.map((r) => r.releaseTitle)).not.toContain(releaseTitle);
      await expect(page.getByText(term, { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Save Blacklist", exact: true }).click();
      // The term is new (absent from the list read before saving), so the saved list can only
      // equal the old list plus this term if the browser save went through.
      const expected = [...normalized(JSON.parse(termsBefore)), term.toLowerCase()].sort();
      expect(normalized(JSON.parse(termsBefore))).not.toContain(term.toLowerCase());
      await expect.poll(async () => normalized(await savedTerms())).toEqual(expected);
    } finally {
      await cleanup.run();
    }
  });

  test("keeps all Import sub-tabs on screen at phone width", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/settings");
    await openSettingsSection(page, "Import");
    for (const name of ["General Config", "Path Mappings", "Security & Scanning", "Help"]) {
      const tab = page.getByRole("tab", { name, exact: true });
      await expect(tab).toBeVisible();
      const bounds = await tab.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
      await tab.click();
      await expect(tab).toHaveAttribute("aria-selected", "true");
    }
    await page.getByRole("tab", { name: "General Config", exact: true }).click();
    await page.screenshot({ path: testInfo.outputPath("settings-mobile-import.png") });
  });
});
