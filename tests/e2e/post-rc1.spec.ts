import http from "node:http";
import type { AddressInfo } from "node:net";
import { test, expect } from "@playwright/test";
import { createCleanup } from "./fakes";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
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
import { DEFAULT_NOTIFICATION_PREFERENCES } from "../../shared/schema";

test.describe("v1.5 changes since RC1", () => {
  test("explains incomplete ClamAV scans and large-file limits", async ({ page }, testInfo) => {
    await page.goto("/settings");
    await openSettingsSection(page, "Import");
    await page.getByRole("tab", { name: "Security & Scanning", exact: true }).click();
    await expect(page.getByText(/A download ClamAV can't fully scan/)).toBeVisible();
    await page.getByText(/A download ClamAV can't fully scan/).scrollIntoViewIfNeeded();
    for (const limit of ["StreamMaxLength", "MaxFileSize", "MaxScanSize"]) {
      await expect(page.getByText(limit, { exact: true })).toBeVisible();
    }
    await page.screenshot({ path: testInfo.outputPath("security-scan-guidance.png") });
  });
  test("refreshes RSS releases without losing the enabled feed configuration", async ({ page }) => {
    // The feed is the outside service: a tiny RSS server that gains an item after the first read.
    const word = uniqueWord();
    const itemTitle = `Portal Release ${word}`;
    const itemLink = `https://feed.example/portal-${word}`;
    let published = false;
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/rss+xml" });
      const item = published
        ? `<item><title>${itemTitle}</title><link>${itemLink}</link><guid>${itemLink}</guid><pubDate>${new Date().toUTCString()}</pubDate></item>`
        : "";
      res.end(
        `<?xml version="1.0"?><rss version="2.0"><channel><title>Feed</title>${item}</channel></rss>`
      );
    });
    const cleanup = createCleanup();
    try {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      cleanup.defer(() => new Promise<void>((resolve) => server.close(() => resolve())));
      const feedName = `Release feed ${word}`;
      await page.goto("/");
      // The setup project already turned the default public feeds off. Pause any feed that is
      // enabled anyway (a re-run on an old database) so only the loopback feed is read, and
      // restore it afterwards.
      const existing = (await (await page.request.get("/api/rss/feeds")).json()) as {
        id: string;
        enabled: boolean;
      }[];
      for (const other of existing.filter((f) => f.enabled)) {
        const paused = await apiSend(page, "PUT", `/api/rss/feeds/${other.id}`, { enabled: false });
        expect(paused.ok()).toBe(true);
        cleanup.defer(async () => {
          const restored = await apiSend(page, "PUT", `/api/rss/feeds/${other.id}`, {
            enabled: true,
          });
          if (!restored.ok()) throw new Error(`Restoring feed ${other.id}: ${restored.status()}`);
        });
      }
      const created = await apiSend(page, "POST", "/api/rss/feeds", {
        name: feedName,
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/rss`,
        type: "custom",
        enabled: true,
      });
      const feed = (await created.json().catch(() => ({}))) as { id?: string };
      if (feed.id) cleanup.defer(() => apiDelete(page, `/api/rss/feeds/${feed.id}`));
      expect(created.ok()).toBe(true);
      // Let every refresh already queued (startup run, this feed's first fetch) finish before the
      // item is published, so the browser's refresh cannot join a run that predates the item.
      for (let i = 0; i < 2; i++) {
        const settled = await apiSend(page, "POST", "/api/rss/refresh");
        expect(settled.ok()).toBe(true);
      }
      await page.goto("/rss");
      await expect(page.getByText(itemTitle, { exact: true })).toHaveCount(0);
      published = true;
      await page.getByRole("button", { name: "Refresh Feeds", exact: true }).click();
      await expect(page.getByText(itemTitle, { exact: true })).toBeVisible();
      await expect(
        page.getByRole("link", { name: `View original article for ${itemTitle}` })
      ).toHaveAttribute("href", itemLink);
      await page.getByRole("button", { name: "Manage Feeds", exact: true }).click();
      const row = page.getByRole("dialog").getByRole("row").filter({ hasText: feedName });
      await expect(row.getByRole("switch", { name: `Enable feed ${feedName}` })).toBeChecked();
    } finally {
      await cleanup.run();
    }
  });

  test.describe("viewer timezone", () => {
    test.use({ timezoneId: "Pacific/Honolulu" });

    test("year calendar mutes past months and releases by the viewer's local day", async ({
      page,
    }) => {
      await page.clock.setFixedTime(new Date("2026-05-29T12:00:00Z"));
      await page.goto("/");
      const word = uniqueWord();
      const cleanup = createCleanup();
      try {
        for (const [title, releaseDate] of [
          ["April Release", "2026-04-10"],
          ["Yesterday Release", "2026-05-28"],
          ["Today Release", "2026-05-29"],
          ["Future Release", "2026-06-10"],
        ] as const) {
          const igdbId = uniqueId();
          cleanup.defer(() => removeLibraryGame(page, igdbId, `${title} ${word}`));
          await seedGame(page, { title: `${title} ${word}`, igdbId, extra: { releaseDate } });
        }
        await page.goto("/calendar");
        await expect(
          page.getByRole("heading", { name: "April", exact: true }).locator("../..")
        ).toHaveClass(/opacity-50/);
        await expect(page.getByRole("button", { name: /Yesterday Release/ })).toHaveClass(
          /opacity-50/
        );
        await expect(page.getByRole("button", { name: /Today Release/ })).not.toHaveClass(
          /opacity-50/
        );
        await expect(page.getByRole("button", { name: /Future Release/ })).not.toHaveClass(
          /opacity-50/
        );
        await expect(
          page.getByRole("heading", { name: "June", exact: true }).locator("../..")
        ).not.toHaveClass(/opacity-50/);
      } finally {
        await cleanup.run();
      }
    });
  });

  test("Library Import scans on add, enable, path change and enabling post-processing", async ({
    page,
  }) => {
    const folderPath = await mkdtemp(path.join(os.tmpdir(), "questarr-e2e-root-"));
    const changedPath = await mkdtemp(path.join(os.tmpdir(), "questarr-e2e-changed-root-"));
    const settingsResponse = await page.request.get("/api/settings");
    expect(settingsResponse.ok()).toBe(true);
    const initialSettings = await settingsResponse.json();
    let folderId: string | undefined;
    const csrf = (await page.context().cookies()).find((c) => c.name === "questarr_csrf")!.value;
    try {
      await page.goto("/");
      await page.getByTestId("nav-library-import").click();
      await expect(
        page.getByRole("heading", { name: "Library Import", exact: true })
      ).toBeVisible();
      await page.getByRole("button", { name: "Add Folder" }).click();
      const dialog = page.getByRole("dialog", { name: "Add Root Folder" });
      await dialog.getByLabel("Path", { exact: true }).fill(folderPath);
      const created = page.waitForResponse(
        (r) => r.url().endsWith("/api/root-folders") && r.request().method() === "POST"
      );
      await dialog.getByRole("button", { name: "Add Root Folder", exact: true }).click();
      const response = await created;
      expect(response.status()).toBe(201);
      folderId = (await response.json()).id;
      await expect(page.getByText("Root Folder Added", { exact: true })).toBeVisible();
      await expect(
        page.getByRole("switch", { name: `Allow deleting files in ${folderPath}` })
      ).not.toBeChecked();

      const scan = async () => {
        const response = await page.request.get("/api/library/scan/status");
        expect(response.ok()).toBe(true);
        const progress = await response.json();
        return progress.find((entry: { rootFolderId: string }) => entry.rootFolderId === folderId);
      };
      await expect.poll(async () => (await scan())?.status).toBe("completed");
      const firstScan = await scan();
      expect(firstScan.totalCandidates).toBe(0);
      const enabled = page.getByRole("switch", { name: `Enable ${folderPath}`, exact: true });
      await enabled.click();
      await expect(enabled).not.toBeChecked();
      await enabled.click();
      await expect(enabled).toBeChecked();
      await expect
        .poll(async () => {
          const next = await scan();
          return next?.status === "completed" && next.startedAt !== firstScan.startedAt;
        })
        .toBe(true);
      await page.reload();
      await expect(page.getByText(folderPath, { exact: true }).first()).toBeVisible();
      const beforePathChange = await scan();
      const changed = await page.request.patch(`/api/root-folders/${folderId}`, {
        headers: { "X-CSRF-Token": csrf },
        data: { path: changedPath },
      });
      expect(changed.ok()).toBe(true);
      await expect
        .poll(async () => {
          const next = await scan();
          return (
            next?.status === "completed" &&
            next.rootFolderPath === changedPath &&
            next.startedAt !== beforePathChange.startedAt
          );
        })
        .toBe(true);
      await patchUserSettings(page, { enablePostProcessing: false });
      const beforeSettingsChange = await scan();
      await page.goto("/settings");
      await openSettingsSection(page, "Import");
      await page
        .getByText("Enable Post-Processing", { exact: true })
        .locator("../..")
        .getByRole("switch")
        .click();
      await page.getByRole("button", { name: "Save Changes", exact: true }).click();
      await expect(
        page.getByText("Import configuration updated. Scanning your root folders for games now.", {
          exact: true,
        })
      ).toBeVisible();
      await expect
        .poll(async () => {
          const next = await scan();
          return next?.status === "completed" && next.startedAt !== beforeSettingsChange.startedAt;
        })
        .toBe(true);
    } finally {
      const cleanup = createCleanup();
      cleanup.defer(() =>
        patchUserSettings(page, { enablePostProcessing: initialSettings.enablePostProcessing })
      );
      cleanup.defer(() => rm(changedPath, { recursive: true, force: true }));
      cleanup.defer(() => rm(folderPath, { recursive: true, force: true }));
      cleanup.defer(async () => {
        if (!folderId) return;
        const deleted = await page.request.delete(`/api/root-folders/${folderId}`, {
          headers: { "X-CSRF-Token": csrf },
        });
        expect(deleted.status()).toBe(204);
      });
      await cleanup.run();
    }
  });

  test("searches IGDB by another name for an unmatched folder and confirms the match", async ({
    page,
  }) => {
    const entry = {
      rootFolderId: "review-root",
      rootFolderPath: "/games",
      folderName: "Release.Name-GROUP",
      absolutePath: "/games/Release.Name-GROUP",
      candidates: [],
    };
    let matched = false;
    let attempts = 0;
    await page.route("/api/root-folders", (route) => route.fulfill({ json: [] }));
    await page.route("/api/library/scan/status", (route) => route.fulfill({ json: [] }));
    await page.route("/api/library/scan/unmatched", (route) =>
      route.fulfill({ json: matched ? [] : [entry] })
    );
    await page.route("/api/library/scan/unmatched/search", async (route) => {
      expect(route.request().postDataJSON()).toEqual({
        rootFolderId: entry.rootFolderId,
        folderName: entry.folderName,
        query: "Portal",
      });
      attempts += 1;
      await route.fulfill(
        attempts === 1
          ? { status: 500, json: { error: "IGDB search failed" } }
          : { json: [{ igdbId: 71, name: "Portal", releaseYear: 2007 }] }
      );
    });
    await page.route("/api/library/scan/unmatched/match", async (route) => {
      expect(route.request().postDataJSON()).toEqual({
        rootFolderId: entry.rootFolderId,
        folderName: entry.folderName,
        igdbId: 71,
      });
      matched = true;
      await route.fulfill({ json: { gameId: "portal", filesAdded: 1 } });
    });
    await page.goto("/library-import");
    await expect(page.getByText("No IGDB matches found.", { exact: true })).toBeVisible();
    await page.getByLabel(`Search IGDB for ${entry.folderName}`).fill("Portal");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page.getByText("Search Failed", { exact: true })).toBeVisible();
    await expect(page.getByText(entry.folderName, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page.getByRole("button", { name: "Portal (2007)", exact: true }).click();
    await expect(page.getByText("Game Matched", { exact: true })).toBeVisible();
    await expect(page.getByText(entry.folderName, { exact: true })).toHaveCount(0);
  });

  test("persists independent update-notification preferences for shelved and completed games", async ({
    page,
  }) => {
    const initialResponse = await page.request.get("/api/settings");
    expect(initialResponse.ok()).toBe(true);
    const initial = await initialResponse.json();
    try {
      await patchUserSettings(page, {
        notificationPreferences: JSON.stringify(DEFAULT_NOTIFICATION_PREFERENCES),
      });
      await page.goto("/settings");
      await openSettingsSection(page, "Notifications");
      await openSettingsRow(page, "Notification preferences");
      const shelved = page.getByLabel("Notify for shelved games", { exact: true });
      const completed = page.getByLabel("Notify for completed games", { exact: true });
      await expect(shelved).toBeChecked();
      await expect(completed).toBeChecked();
      await shelved.click();
      await expect
        .poll(
          async () =>
            JSON.parse(
              (await (await page.request.get("/api/settings")).json()).notificationPreferences
            ).gameUpdates.includeShelved
        )
        .toBe(false);
      await expect(completed).toBeChecked();
      await completed.click();
      await expect
        .poll(
          async () =>
            JSON.parse(
              (await (await page.request.get("/api/settings")).json()).notificationPreferences
            ).gameUpdates.includeCompleted
        )
        .toBe(false);
      await page.reload();
      await openSettingsSection(page, "Notifications");
      await openSettingsRow(page, "Notification preferences");
      await expect(shelved).not.toBeChecked();
      await expect(completed).not.toBeChecked();
      const saved = await (await page.request.get("/api/settings")).json();
      const preferences = JSON.parse(saved.notificationPreferences);
      expect(preferences.gameUpdates).toMatchObject({
        inApp: true,
        apprise: true,
        includeShelved: false,
        includeCompleted: false,
      });
      expect(preferences.gameReleased).toEqual(DEFAULT_NOTIFICATION_PREFERENCES.gameReleased);
    } finally {
      await patchUserSettings(page, { notificationPreferences: initial.notificationPreferences });
    }
  });

  test("reuses saved Prowlarr defaults, validates priority and clears the saved key for another URL", async ({
    page,
  }) => {
    const saved = {
      url: "http://prowlarr:9696",
      apiKey: "********",
      allowInsecureLan: true,
      priority: 3,
      categories: ["4050"],
    };
    await page.route("/api/indexers/prowlarr/settings", (route) => route.fulfill({ json: saved }));
    await page.route("/api/indexers/prowlarr/sync", async (route) => {
      expect(route.request().postDataJSON()).toEqual({
        url: "https://prowlarr.example",
        apiKey: "replacement-test-key",
        allowInsecureLan: false,
        priority: 4,
        categories: ["4050"],
      });
      await route.fulfill({
        json: { success: true, message: "Synced test indexers", results: [] },
      });
    });
    await page.goto("/indexers");
    await page.getByTestId("button-sync-prowlarr").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("Prowlarr URL")).toHaveValue(saved.url);
    await expect(dialog.getByLabel("API Key", { exact: true })).toHaveValue(saved.apiKey);
    await expect(
      dialog.getByText("Using the saved key. Type a new one to replace it.")
    ).toBeVisible();
    await expect(page.getByTestId("multi-select-prowlarr-categories")).toContainText("PC > Games");
    const sync = page.getByTestId("button-sync-prowlarr-confirm");
    await dialog.getByLabel("Priority", { exact: true }).fill("101");
    await expect(sync).toBeDisabled();
    await dialog.getByLabel("Priority", { exact: true }).fill("4");
    await dialog.getByLabel("Allow insecure LAN connection", { exact: true }).click();
    await expect(page.getByTestId("text-prowlarr-insecure-lan-warning")).toBeVisible();
    await dialog.getByLabel("Prowlarr URL").fill("https://prowlarr.example");
    await expect(dialog.getByLabel("API Key", { exact: true })).toHaveValue("");
    await expect(sync).toBeDisabled();
    await dialog.getByLabel("API Key", { exact: true }).fill("replacement-test-key");
    await sync.click();
    await expect(dialog).not.toBeVisible();
    await page.reload();
    await page.getByTestId("button-sync-prowlarr").click();
    await expect(dialog.getByLabel("Prowlarr URL")).toHaveValue(saved.url);
  });

  test("keeps HTTP consent revoked after a failed sync and reopening the dialog", async ({
    page,
  }, testInfo) => {
    const saved = {
      url: "http://prowlarr:9696",
      apiKey: "********",
      allowInsecureLan: true,
      priority: 3,
      categories: ["4050"],
    };
    let settingsReads = 0;
    let indexerReads = 0;
    let syncAttempts = 0;
    await page.route("/api/indexers/prowlarr/settings", (route) => {
      settingsReads++;
      return route.fulfill({ json: saved });
    });
    await page.route("/api/indexers", (route) => {
      indexerReads++;
      return route.fulfill({ json: [] });
    });
    await page.route("/api/indexers/prowlarr/sync", async (route) => {
      syncAttempts++;
      expect(route.request().postDataJSON().allowInsecureLan).not.toBe(true);
      expect(route.request().postDataJSON().apiKey).toBe(saved.apiKey);
      saved.allowInsecureLan = false;
      await route.fulfill({ status: 500, json: { error: "HTTP credentials require HTTPS" } });
    });
    await page.goto("/indexers");
    await page.getByTestId("button-sync-prowlarr").click();
    const consent = page.getByTestId("checkbox-prowlarr-insecure-lan");
    await expect(consent).toBeChecked();
    await page.getByLabel("Prowlarr URL").fill(`${saved.url}/`);
    await expect(page.getByLabel("API Key", { exact: true })).toHaveValue(saved.apiKey);
    await consent.click();
    await page.screenshot({ path: testInfo.outputPath("prowlarr-equivalent-url.png") });
    const initialIndexerReads = indexerReads;
    await page.getByTestId("button-sync-prowlarr-confirm").click();
    await expect(page.getByText("Sync failed", { exact: true })).toBeVisible();
    await expect.poll(() => settingsReads).toBe(2);
    await expect.poll(() => indexerReads).toBeGreaterThan(initialIndexerReads);
    await page.getByTestId("button-cancel-prowlarr").click();
    await page.getByTestId("button-sync-prowlarr").click();
    await expect(consent).not.toBeChecked();
    await expect(page.getByTestId("text-prowlarr-insecure-lan-warning")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("prowlarr-revocation.png") });
    // A subsequent attempt must not silently send the previous opt-in again.
    await page.getByTestId("button-sync-prowlarr-confirm").click();
    await expect.poll(() => syncAttempts).toBe(2);
    await expect(consent).not.toBeChecked();
  });

  // Stays stubbed: the settings endpoint can't clear Apprise once saved (an unconfigured state
  // needs a URL or notification URLs), so a real save would leave the shared account configured.
  test("shows masked Apprise login credentials and warns about HTTP", async ({ page }) => {
    const saved = {
      configured: true,
      mode: "api",
      apiUrl: "https://apprise.example",
      key: "test-config",
      urls: "",
      username: "questarr",
      password: "********",
    };
    let saves = 0;
    await page.route("/api/settings/apprise", async (route) => {
      if (route.request().method() === "POST") {
        expect(route.request().postDataJSON()).toMatchObject({
          mode: "api",
          username: "questarr",
          password: saved.password,
        });
        saves += 1;
        await route.fulfill({ json: { success: true } });
      } else {
        await route.fulfill({ json: saved });
      }
    });
    await page.goto("/settings");
    await openSettingsSection(page, "Notifications");
    await openSettingsRow(page, "Apprise");
    await expect(page.locator("#apprise-password")).toHaveValue(saved.password);
    await page.locator("#apprise-api-url").fill("http://apprise:8000");
    await expect(page.getByText(/This API URL uses http:\/\//)).toBeVisible();
    await page.locator("#apprise-api-url").fill(saved.apiUrl);
    await expect(page.getByText(/This API URL uses http:\/\//)).toHaveCount(0);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => saves).toBe(1);
    await page.reload();
    await openSettingsSection(page, "Notifications");
    await openSettingsRow(page, "Apprise");
    await expect(page.locator("#apprise-username")).toHaveValue(saved.username);
    await expect(page.locator("#apprise-password")).toHaveValue(saved.password);
    await page.getByLabel("Mode", { exact: true }).click();
    await page.getByRole("option", { name: "CLI", exact: true }).click();
    await expect(page.locator("#apprise-password")).toHaveCount(0);
    await page.getByLabel("Mode", { exact: true }).click();
    await page.getByRole("option", { name: "API", exact: true }).click();
    await expect(page.locator("#apprise-password")).toHaveValue(saved.password);
  });
});
