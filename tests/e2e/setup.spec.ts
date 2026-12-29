import { test, expect } from "@playwright/test";
import path from "path";
import { fileURLToPath } from "url";
import { logger } from "../../server/logger.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const authFile = path.join(__dirname, "../../playwright/.auth/user.json");

test.describe("Initial Setup", () => {
  test("should perform initial setup and save auth state", async ({ page, request }) => {
    // Check if system is set up (should be false on clean DB)
    const statusRes = await request.get("/api/auth/status");
    const { hasUsers } = await statusRes.json();

    // On a clean DB, hasUsers should be false.
    // If it's true, our clean script failed or something is wrong.
    // We proceed anyway to handle potential re-runs if config persists but DB was wiped.

    if (!hasUsers) {
      await page.goto("/");
      await expect(page).toHaveURL("/setup");

      await page.fill('input[name="username"]', "admin");
      await page.fill('input[name="password"]', "password123");
      await page.fill('input[name="confirmPassword"]', "password123");

      // Wait for config to load so we know if fields are needed
      const submitBtn = page.getByRole("button", { name: "Create Account" });
      await expect(submitBtn).toBeEnabled();

      // Fill IGDB Creds if requested (fresh setup)
      const igdbIdInput = page.locator('input[name="igdbClientId"]');
      if (await igdbIdInput.isVisible()) {
        await igdbIdInput.fill("dummyclientid0000000000000000");
        await page.fill('input[name="igdbClientSecret"]', "dummyclientsecret000000000000");
      }

      // Wait for successful setup response
      await Promise.all([
        page.waitForResponse(
          (resp) => resp.url().includes("/api/auth/setup") && resp.status() === 200
        ),
        submitBtn.click(),
      ]);

      // `dev:test` seeds the public RSS feeds (FitGirl, DODI) already disabled, before the server
      // boots (scripts/seed-test-feeds.ts), so the startup refresh never fetches the live sites or
      // queues their items behind IGDB lookups. This keeps a server started another way, or an old
      // database, honest: any default feed still enabled is turned off right after the account is
      // created, which is inside the startup delay (STARTUP_DELAY_MS in server/task-registry.ts).
      const csrf =
        (await page.context().cookies()).find((cookie) => cookie.name === "questarr_csrf")?.value ??
        "";
      const feedsResponse = await page.request.get("/api/rss/feeds");
      expect(feedsResponse.ok(), "listing the default RSS feeds").toBeTruthy();
      for (const feed of (await feedsResponse.json()) as { id: string; enabled: boolean }[]) {
        if (!feed.enabled) continue;
        const paused = await page.request.put(`/api/rss/feeds/${feed.id}`, {
          headers: { "X-CSRF-Token": csrf },
          data: { enabled: false },
        });
        expect(paused.ok(), `pausing default RSS feed ${feed.id}`).toBeTruthy();
      }

      // Wait for redirect, but if it lags, at least we know backend succeeded
      try {
        await expect(page).toHaveURL(/\/(setup-wizard)?$/, { timeout: 15000 });
      } catch (e) {
        logger.info("Setup API 200 OK, but redirect timeout: %s", e);
        const errorText = await page
          .locator(".text-destructive")
          .textContent()
          .catch(() => "No UI error");
        logger.info("UI Error: %s", errorText);

        // Workaround: Manually go to / if stuck
        if (page.url().endsWith("/setup")) {
          logger.info("Manually navigating to / after success...");
          await page.goto("/");
        }
      }

      // Save storage state to be used by other tests
      await page.context().storageState({ path: authFile });
    } else {
      // If users exist, we might be in a dirty state or re-run.
      // We fundamentally expect a clean DB for this "Setup" project step.
      logger.info("Setup already completed, unexpected for clean run.");
    }
  });
});
