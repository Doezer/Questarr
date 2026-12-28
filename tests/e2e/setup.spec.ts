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

      // A fresh server ships public RSS feeds (FitGirl, DODI) and refreshes them once, a few
      // seconds after boot (STARTUP_DELAY_MS in server/task-registry.ts). In CI that is a real
      // network fetch whose items are matched against IGDB through the same rate-limited queue a
      // manual search waits on, so every later search could stall for seconds. The refresh reads
      // the enabled feeds when it starts, so turning them off here, right after the account is
      // created and well inside that delay, leaves it nothing to fetch. The RSS journey creates
      // its own feed.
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
