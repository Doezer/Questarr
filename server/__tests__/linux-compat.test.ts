import { beforeEach, describe, expect, it, vi } from "vitest";

const safeFetch = vi.fn();
const updateGame = vi.fn();
const getAllGames = vi.fn();

vi.mock("../ssrf.js", () => ({ safeFetch: (...args: unknown[]) => safeFetch(...args) }));
vi.mock("../storage.js", () => ({
  storage: {
    updateGame: (...args: unknown[]) => updateGame(...args),
    getAllGames: () => getAllGames(),
  },
}));
vi.mock("../socket.js", () => ({ notifyUser: vi.fn() }));
vi.mock("../logger.js", () => ({
  igdbLogger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import {
  LINUX_COMPAT_TTL_MS,
  fetchDeckStatus,
  fetchProtonTier,
  lookupLinuxCompat,
  refreshGameLinuxCompat,
  refreshStaleLinuxCompat,
} from "../linux-compat.js";
import type { Game } from "../../shared/schema.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function route(handlers: { proton: () => Response; deck: () => Response }) {
  safeFetch.mockImplementation(async (url: string) =>
    new URL(url).hostname === "www.protondb.com" ? handlers.proton() : handlers.deck()
  );
}

beforeEach(() => {
  safeFetch.mockReset();
  updateGame.mockReset();
  getAllGames.mockReset();
});

describe("fetchProtonTier", () => {
  it("returns the ProtonDB tier", async () => {
    safeFetch.mockResolvedValue(json({ tier: "gold" }));
    expect(await fetchProtonTier(1)).toBe("gold");
  });
  it("treats a 404 as pending, not as an error", async () => {
    safeFetch.mockResolvedValue(new Response("", { status: 404 }));
    expect(await fetchProtonTier(1)).toBe("pending");
  });
  it("throws on server errors so no false answer is stored", async () => {
    safeFetch.mockResolvedValue(new Response("", { status: 503 }));
    await expect(fetchProtonTier(1)).rejects.toThrow();
  });
  it("ignores an unknown tier name", async () => {
    safeFetch.mockResolvedValue(json({ tier: "mythril" }));
    expect(await fetchProtonTier(1)).toBeNull();
  });
});

describe("fetchDeckStatus", () => {
  it.each([
    [3, "verified"],
    [2, "playable"],
    [1, "unsupported"],
    [0, "unknown"],
  ])("maps category %i to %s", async (category, expected) => {
    safeFetch.mockResolvedValue(json({ success: 1, results: { resolved_category: category } }));
    expect(await fetchDeckStatus(1)).toBe(expected);
  });
  it("returns null when Steam reports failure", async () => {
    safeFetch.mockResolvedValue(json({ success: 2 }));
    expect(await fetchDeckStatus(1)).toBeNull();
  });
});

describe("lookupLinuxCompat", () => {
  it("keeps one source when the other fails", async () => {
    route({
      proton: () => json({ tier: "silver" }),
      deck: () => new Response("", { status: 500 }),
    });
    expect(await lookupLinuxCompat(1)).toEqual({ protonTier: "silver", deckStatus: undefined });
  });
  it("throws when both sources fail", async () => {
    route({
      proton: () => new Response("", { status: 500 }),
      deck: () => new Response("", { status: 500 }),
    });
    await expect(lookupLinuxCompat(1)).rejects.toThrow();
  });
});

describe("refreshGameLinuxCompat", () => {
  it("stores the lookup and the check time", async () => {
    route({
      proton: () => json({ tier: "platinum" }),
      deck: () => json({ success: 1, results: { resolved_category: 3 } }),
    });
    updateGame.mockResolvedValue({ id: "g1" });
    await refreshGameLinuxCompat({ id: "g1", steamAppId: 10 } as Game);
    expect(updateGame).toHaveBeenCalledWith(
      "g1",
      expect.objectContaining({ protonTier: "platinum", deckStatus: "verified" })
    );
    expect(updateGame.mock.calls[0]?.[1].linuxCompatCheckedAt).toBeInstanceOf(Date);
  });
  it("keeps the stored value of a source that failed", async () => {
    route({
      proton: () => json({ tier: "gold" }),
      deck: () => new Response("", { status: 500 }),
    });
    updateGame.mockResolvedValue({ id: "g1" });
    await refreshGameLinuxCompat({ id: "g1", steamAppId: 10, deckStatus: "verified" } as Game);
    expect(updateGame).toHaveBeenCalledWith("g1", expect.objectContaining({ protonTier: "gold" }));
    // The failed source is left out of the update entirely.
    expect(updateGame.mock.calls[0]?.[1]).not.toHaveProperty("deckStatus");
  });
  it("sets the check time back after a partial failure so the game is retried soon", async () => {
    route({
      proton: () => json({ tier: "gold" }),
      deck: () => new Response("", { status: 500 }),
    });
    updateGame.mockResolvedValue({ id: "g1" });
    await refreshGameLinuxCompat({ id: "g1", steamAppId: 10 } as Game);
    const checkedAt = updateGame.mock.calls[0]?.[1].linuxCompatCheckedAt as Date;
    expect(Date.now() - checkedAt.getTime()).toBeGreaterThan(LINUX_COMPAT_TTL_MS - 2 * 86_400_000);
  });
  it("does nothing for a game without a Steam app id", async () => {
    await refreshGameLinuxCompat({ id: "g1", steamAppId: null } as Game);
    expect(safeFetch).not.toHaveBeenCalled();
    expect(updateGame).not.toHaveBeenCalled();
  });
});

describe("refreshStaleLinuxCompat", () => {
  it("reports nothing to do when every game is fresh or has no Steam id", async () => {
    getAllGames.mockResolvedValue([
      { id: "a", steamAppId: null, linuxCompatCheckedAt: null },
      { id: "b", steamAppId: 5, linuxCompatCheckedAt: new Date() },
    ]);
    expect(await refreshStaleLinuxCompat()).toMatchObject({ skipped: true });
    expect(safeFetch).not.toHaveBeenCalled();
  });
  it("leaves the check time alone when a lookup fails, so the game is retried", async () => {
    getAllGames.mockResolvedValue([{ id: "a", steamAppId: 5, linuxCompatCheckedAt: null }]);
    safeFetch.mockResolvedValue(new Response("", { status: 500 }));
    await expect(refreshStaleLinuxCompat()).rejects.toThrow("lookups failed");
    expect(updateGame).not.toHaveBeenCalled();
  });
});
