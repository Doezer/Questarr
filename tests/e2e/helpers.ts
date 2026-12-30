import { expect, type Page } from "@playwright/test";

/**
 * Add a game straight through the API, so journeys that are about what happens
 * to a game in the library don't depend on IGDB being reachable. State-changing
 * requests need the double-submit CSRF header the browser client sends.
 */
export async function seedGame(
  page: Page,
  game: {
    title: string;
    igdbId: number;
    status?: string;
    timeToBeatNormally?: number;
    /** Any other game field the create endpoint accepts, such as `expansions`. */
    extra?: Record<string, unknown>;
  }
): Promise<{ id: string; title: string }> {
  const cookies = await page.context().cookies();
  const csrf = cookies.find((c) => c.name === "questarr_csrf")?.value ?? "";
  const response = await page.request.post("/api/games", {
    headers: { "X-CSRF-Token": csrf },
    data: {
      title: game.title,
      igdbId: game.igdbId,
      status: game.status ?? "wanted",
      timeToBeatNormally: game.timeToBeatNormally,
      platforms: ["PC (Microsoft Windows)"],
      genres: ["Adventure"],
      releaseDate: "2020-01-15",
      ...game.extra,
    },
  });
  if (!response.ok()) {
    throw new Error(
      `Seeding "${game.title}" failed: ${response.status()} ${await response.text()}`
    );
  }
  return (await response.json()) as { id: string; title: string };
}

/**
 * Remove a seeded library game; safe to call even if the seed never returned. It matches both the
 * igdbId and the unique title, so an igdbId collision with someone else's game never deletes it.
 */
export async function removeLibraryGame(page: Page, igdbId: number, title: string): Promise<void> {
  const response = await page.request.get("/api/games?includeHidden=true");
  if (!response.ok()) throw new Error(`Listing games failed: ${response.status()}`);
  const games = (await response.json()) as { id: string; igdbId: number; title: string }[];
  const entry = games.find((g) => g.igdbId === igdbId && g.title === title);
  if (entry) await apiDelete(page, `/api/games/${entry.id}`);
}

/** A per-run id so a re-run against the same database never collides with earlier data. */
export function uniqueId(): number {
  return 900_000 + Math.floor(Math.random() * 99_999);
}

/** Update user settings directly, including the CSRF header required by mutations. */
export async function patchUserSettings(
  page: Page,
  updates: Record<string, unknown>
): Promise<void> {
  const cookies = await page.context().cookies();
  const csrf = cookies.find((cookie) => cookie.name === "questarr_csrf")?.value ?? "";
  const response = await page.request.patch("/api/settings", {
    headers: { "X-CSRF-Token": csrf },
    data: updates,
  });
  if (!response.ok()) {
    throw new Error(`Updating settings failed: ${response.status()} ${await response.text()}`);
  }
}

const SETTINGS_SECTION_SLUGS: Record<string, string> = {
  General: "general",
  "Search & Downloads": "search-downloads",
  "Release Scoring": "release-scoring",
  Notifications: "notifications",
  Connections: "connections",
  Import: "import",
  Security: "security",
  System: "system",
};

/**
 * Open a settings section by its title, the way a user does: through the sidebar. Without a
 * sidebar (a phone) it goes to the section's page directly.
 */
export async function openSettingsSection(page: Page, title: string): Promise<void> {
  const slug = SETTINGS_SECTION_SLUGS[title];
  if (!slug) throw new Error(`Unknown settings section "${title}"`);
  const path = `/settings/${slug}`;
  if (new URL(page.url()).pathname === path) return;
  const link = page.getByTestId(`nav-${title.toLowerCase().replace(/\s+/g, "-")}`);
  if (await link.isVisible()) {
    await link.click();
  } else {
    await page.goto(path);
  }
  await page.waitForURL((url) => url.pathname === path);
}

/**
 * Open one row of a settings page by its title (for example "Steam"). Pages list each
 * setting group as a collapsed row, so a journey has to open the row before it reaches the settings.
 */
export async function openSettingsRow(page: Page, title: string): Promise<void> {
  const row = page.getByRole("button", { name: new RegExp(`^${title}\\b`) });
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "true");
}

/** Send a state-changing API request with the double-submit CSRF header the browser client sends. */
export async function apiSend(
  page: Page,
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  data?: unknown
) {
  const cookies = await page.context().cookies();
  const csrf = cookies.find((c) => c.name === "questarr_csrf")?.value ?? "";
  return page.request.fetch(url, { method, headers: { "X-CSRF-Token": csrf }, data });
}

/** Delete through the API and fail loudly: a leftover record would leak into later journeys. */
export async function apiDelete(page: Page, url: string) {
  const res = await apiSend(page, "DELETE", url);
  if (!res.ok() && res.status() !== 404) {
    throw new Error(`DELETE ${url} failed: ${res.status()} ${await res.text().catch(() => "")}`);
  }
}

/** A short letters-only token to put in a title, so a journey's data never matches another's. */
export function uniqueWord(): string {
  return `Zq${Math.random()
    .toString(36)
    .replace(/[^a-z]/g, "")
    .slice(0, 6)}`;
}
