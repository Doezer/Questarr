import { test, expect } from "@playwright/test";
import { apiSend, uniqueId } from "./helpers";

const PROFILE_NAME = "E2E laptop";

const game = (title: string, ramMb: number) => ({
  id: `e2e-${ramMb}`,
  title,
  status: "owned",
  steamAppId: 1,
  platforms: ["PC (Microsoft Windows)"],
  genres: ["Adventure"],
  userRating: null,
  addedAt: "2026-01-01T00:00:00.000Z",
  systemRequirements: {
    steamAppId: 1,
    minimum: { os: null, cpu: null, gpu: null, vramMb: null, diskMb: null, notes: null, ramMb },
    recommended: null,
  },
});

test("filters the library by what a hardware profile can run", async ({ page }) => {
  await page.goto("/");
  // Creating a default profile clears the flag elsewhere, so remember who had it.
  const existing = (await (await page.request.get("/api/hardware-profiles")).json()) as {
    id: string;
    isDefaultFilter: boolean;
  }[];
  const previousDefault = existing.find((p) => p.isDefaultFilter);
  const created = await apiSend(page, "POST", "/api/hardware-profiles", {
    name: `${PROFILE_NAME} ${uniqueId()}`,
    ramMb: 16384,
    isDefaultFilter: true,
  });
  expect(created.ok()).toBe(true);
  const profile = (await created.json()) as { id: string };

  // Requirements come from Steam, so the game list is stubbed to stay offline.
  await page.route(/\/api\/games\?/, (route) =>
    route.fulfill({ json: [game("E2E Light Game", 4096), game("E2E Heavy Game", 65536)] })
  );
  try {
    await page.reload();
    await expect(page.getByText("E2E Heavy Game").first()).toBeVisible();

    await page.getByRole("button", { name: "Toggle filters" }).click();
    await page.getByRole("combobox", { name: "Hardware fit" }).click();
    await page.getByRole("option", { name: "Should run" }).click();

    await expect(page.getByText("E2E Heavy Game")).toHaveCount(0);
    await expect(page.getByText("E2E Light Game").first()).toBeVisible();
  } finally {
    // apiSend does not throw on an error status, and a failed delete must not skip the restore.
    try {
      const removed = await apiSend(page, "DELETE", `/api/hardware-profiles/${profile.id}`);
      expect(removed.ok()).toBe(true);
    } finally {
      if (previousDefault) {
        const restored = await apiSend(
          page,
          "PATCH",
          `/api/hardware-profiles/${previousDefault.id}`,
          { isDefaultFilter: true }
        );
        expect(restored.ok()).toBe(true);
      }
    }
  }
});
