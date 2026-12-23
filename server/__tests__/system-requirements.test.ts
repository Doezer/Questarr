import { beforeEach, describe, expect, it, vi } from "vitest";

const safeFetch = vi.fn();
const updateGame = vi.fn();
const getAllGames = vi.fn();
const getGame = vi.fn();

vi.mock("../ssrf.js", () => ({ safeFetch: (...args: unknown[]) => safeFetch(...args) }));
vi.mock("../storage.js", () => ({
  storage: {
    updateGame: (...args: unknown[]) => updateGame(...args),
    getAllGames: () => getAllGames(),
    getGame: (...args: unknown[]) => getGame(...args),
  },
}));
vi.mock("../socket.js", () => ({ notifyUser: vi.fn() }));
vi.mock("../logger.js", () => ({
  igdbLogger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import {
  SYSTEM_REQUIREMENTS_TTL_MS,
  fetchSteamRequirements,
  refreshGameRequirements,
  refreshStaleRequirements,
} from "../system-requirements.js";
import type { Game } from "../../shared/schema.js";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const appDetails = (id: number, pc: unknown) =>
  json({ [id]: { success: true, data: { pc_requirements: pc } } });

beforeEach(() => {
  safeFetch.mockReset();
  updateGame.mockReset();
  getAllGames.mockReset();
  // The row is there unless a test says otherwise.
  getGame.mockReset().mockResolvedValue({ id: "g" });
});

describe("fetchSteamRequirements", () => {
  it("parses the pc_requirements of the app", async () => {
    safeFetch.mockResolvedValue(appDetails(7, { minimum: "Memory: 4 GB", recommended: "" }));
    const result = await fetchSteamRequirements(7);
    expect(result?.minimum?.ramMb).toBe(4096);
    expect(result?.recommended).toBeNull();
    expect(String(safeFetch.mock.calls[0]?.[0])).toContain("appids=7");
    // Steam answers an empty list to filters=pc_requirements; the field comes with "basic".
    expect(String(safeFetch.mock.calls[0]?.[0])).toContain("filters=basic&");
  });
  it("returns null when Steam has no data for the app", async () => {
    safeFetch.mockResolvedValue(json({ "7": { success: false } }));
    expect(await fetchSteamRequirements(7)).toBeNull();
  });
  it("throws on HTTP errors and malformed answers", async () => {
    safeFetch.mockResolvedValue(new Response("", { status: 429 }));
    await expect(fetchSteamRequirements(7)).rejects.toThrow();
    safeFetch.mockResolvedValue(json({ "7": {} }));
    await expect(fetchSteamRequirements(7)).rejects.toThrow();
    safeFetch.mockResolvedValue(json({}));
    await expect(fetchSteamRequirements(7)).rejects.toThrow();
  });
});

describe("refreshGameRequirements", () => {
  it("skips games without a Steam app id", async () => {
    const game = { id: "g", steamAppId: null } as Game;
    expect(await refreshGameRequirements(game)).toBe(game);
    expect(safeFetch).not.toHaveBeenCalled();
  });
  it("stores requirements and the check time", async () => {
    safeFetch.mockResolvedValue(appDetails(7, { minimum: "Memory: 4 GB" }));
    updateGame.mockResolvedValue({ id: "g", userId: "u" });
    await refreshGameRequirements({ id: "g", steamAppId: 7 } as Game);
    const patch = updateGame.mock.calls[0]?.[1];
    expect(patch.systemRequirements.minimum.ramMb).toBe(4096);
    expect(patch.requirementsCheckedAt).toBeInstanceOf(Date);
  });
  it("keeps stored requirements when Steam has no data, but records the check", async () => {
    safeFetch.mockResolvedValue(json({ "7": { success: false } }));
    updateGame.mockResolvedValue({ id: "g" });
    await refreshGameRequirements({ id: "g", steamAppId: 7 } as Game);
    const patch = updateGame.mock.calls[0]?.[1];
    expect("systemRequirements" in patch).toBe(false);
    expect(patch.requirementsCheckedAt).toBeInstanceOf(Date);
  });
});

describe("refreshGameRequirements without Steam data", () => {
  beforeEach(() => safeFetch.mockResolvedValue(json({ "7": { success: false } })));
  const stored = (steamAppId: number) => ({
    steamAppId,
    minimum: { ramMb: 4096 },
    recommended: null,
    source: "steam",
  });

  it("marks kept requirements as current so they wait out the TTL", async () => {
    const game = { id: "g", steamAppId: 7 } as Game;
    getGame.mockResolvedValue({ ...game, systemRequirements: stored(7) });
    await refreshGameRequirements(game);
    expect(updateGame.mock.calls[0]?.[1].systemRequirements).toEqual({ ...stored(7), version: 2 });
  });
  it("drops requirements that belong to a previously linked app", async () => {
    const game = { id: "g", steamAppId: 7 } as Game;
    getGame.mockResolvedValue({ ...game, systemRequirements: stored(6) });
    await refreshGameRequirements(game);
    expect(updateGame.mock.calls[0]?.[1].systemRequirements).toMatchObject({
      steamAppId: 7,
      minimum: null,
    });
  });
});

describe("refresh of a game deleted meanwhile", () => {
  it("writes nothing", async () => {
    safeFetch.mockResolvedValue(json({ "7": { success: false } }));
    getGame.mockResolvedValue(undefined);
    expect(await refreshGameRequirements({ id: "gone", steamAppId: 7 } as Game)).toBeUndefined();
    expect(updateGame).not.toHaveBeenCalled();
  });
});

describe("overlapping refreshes of one game", () => {
  it("does not let a check without data undo the one before it", async () => {
    const game = { id: "g", steamAppId: 7 } as Game;
    let row: Game = game;
    getGame.mockImplementation(async () => row);
    updateGame.mockImplementation(async (_id: string, patch: Partial<Game>) => {
      row = { ...row, ...patch };
      return row;
    });
    safeFetch
      .mockResolvedValueOnce(appDetails(7, { minimum: "Memory: 4 GB" }))
      .mockResolvedValueOnce(json({ "7": { success: false } }));
    await Promise.all([refreshGameRequirements(game), refreshGameRequirements(game)]);
    expect(row.systemRequirements?.minimum?.ramMb).toBe(4096);
  });
  it("runs the next check even when the one before it fails", async () => {
    const game = { id: "g", steamAppId: 7 } as Game;
    updateGame.mockResolvedValue({ id: "g" });
    safeFetch
      .mockResolvedValueOnce(new Response("", { status: 429 }))
      .mockResolvedValueOnce(appDetails(7, { minimum: "Memory: 4 GB" }));
    const first = refreshGameRequirements(game);
    const second = refreshGameRequirements(game);
    await expect(first).rejects.toThrow("429");
    await expect(second).resolves.toEqual({ id: "g" });
  });
});

describe("refreshStaleRequirements", () => {
  it("re-checks a game whose stored requirements belong to another Steam app", async () => {
    vi.useFakeTimers();
    getAllGames.mockResolvedValue([
      {
        id: "a",
        userId: "u",
        steamAppId: 8,
        requirementsCheckedAt: new Date(),
        systemRequirements: { steamAppId: 7, minimum: null, recommended: null, source: "steam" },
      },
    ]);
    safeFetch.mockResolvedValue(appDetails(8, { minimum: "Memory: 4 GB" }));
    updateGame.mockResolvedValue({ id: "a", userId: "u" });
    const run = refreshStaleRequirements();
    await vi.runAllTimersAsync();
    await run;
    vi.useRealTimers();
    expect(updateGame.mock.calls[0]?.[1].systemRequirements.steamAppId).toBe(8);
  });

  it("re-reads requirements stored by an older version", async () => {
    vi.useFakeTimers();
    getAllGames.mockResolvedValue([
      {
        id: "old",
        userId: "u",
        steamAppId: 9,
        requirementsCheckedAt: new Date(),
        systemRequirements: { steamAppId: 9, minimum: null, recommended: null, source: "steam" },
      },
    ]);
    safeFetch.mockResolvedValue(appDetails(9, { minimum: "Memory: 4 GB" }));
    updateGame.mockResolvedValue({ id: "old", userId: "u" });
    const run = refreshStaleRequirements();
    await vi.runAllTimersAsync();
    await run;
    vi.useRealTimers();
    expect(updateGame.mock.calls[0]?.[1].systemRequirements.version).toBe(2);
  });

  it("does nothing when every game is fresh or has no Steam id", async () => {
    getAllGames.mockResolvedValue([
      { id: "a", steamAppId: null, requirementsCheckedAt: null },
      { id: "b", steamAppId: 5, requirementsCheckedAt: new Date() },
    ]);
    expect(await refreshStaleRequirements()).toMatchObject({ skipped: true });
    expect(safeFetch).not.toHaveBeenCalled();
  });
  it("leaves the check time alone when a lookup fails", async () => {
    vi.useFakeTimers();
    getAllGames.mockResolvedValue([
      {
        id: "a",
        steamAppId: 5,
        requirementsCheckedAt: new Date(Date.now() - SYSTEM_REQUIREMENTS_TTL_MS - 1000),
      },
    ]);
    safeFetch.mockResolvedValue(new Response("", { status: 503 }));
    const run = refreshStaleRequirements();
    const outcome = expect(run).rejects.toThrow("lookups failed");
    await vi.runAllTimersAsync();
    await outcome;
    vi.useRealTimers();
    expect(updateGame).not.toHaveBeenCalled();
    // The failed game is left out of the next batches for a while.
    expect(await refreshStaleRequirements()).toMatchObject({ skipped: true });
  });
});
