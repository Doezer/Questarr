import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";
import express from "express";
import request from "supertest";

vi.mock("../auth.js", () => ({
  authenticateToken: (req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = { id: "u1" };
    next();
  },
}));
vi.mock("../middleware.js", () => ({
  igdbRateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock("../storage.js", () => ({
  storage: { getUserGames: vi.fn(), updateGame: vi.fn() },
}));
vi.mock("../game-quick-add.js", () => ({ quickAddGameByTitle: vi.fn() }));
vi.mock("../socket.js", () => ({ notifyUser: vi.fn() }));
vi.mock("../gog-wishlist.js", () => ({
  fetchGogWishlist: vi.fn(),
  GogWishlistError: class extends Error {},
}));

import { storage } from "../storage.js";
import { quickAddGameByTitle } from "../game-quick-add.js";
import { wishlistRoutes } from "../wishlist-routes.js";
import { parseWatcharrExport } from "../../shared/watcharr-import.js";

// Shaped like Watcharr's real export: the `[]Watched` JSON of server/database/entity/watched.go.
const exportFile = [
  {
    id: 1,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    deletedAt: null,
    status: "FINISHED",
    rating: 9.5,
    thoughts: "",
    pinned: false,
    game: { id: 7, igdbId: 113112, name: "Hades", updatedAt: "2026-01-01T00:00:00Z", rating: 93 },
    activity: [],
  },
  { id: 2, status: "PLANNED", rating: 0, game: { igdbId: 26226, name: "Celeste" }, activity: [] },
  { id: 3, status: "FINISHED", rating: 8, content: { type: "movie", title: "Heat" }, activity: [] },
  { id: 4, status: "HOLD", rating: 0, game: { igdbId: 1, name: "Already Here" }, activity: [] },
];

describe("POST /api/watcharr/import", () => {
  const app = express().use(express.json()).use(wishlistRoutes);

  beforeEach(() => {
    vi.resetAllMocks();
    (storage.getUserGames as Mock).mockResolvedValue([
      { id: "g9", title: "Already Here", igdbId: 1, status: "owned" },
    ]);
    (quickAddGameByTitle as Mock).mockImplementation(
      async (_u: string, title: string, o: { status: string; igdbId?: number }) => ({
        outcome: "added",
        game: { id: `new-${o.igdbId}`, title, igdbId: o.igdbId, status: o.status },
      })
    );
  });

  it("imports the games of a real-shaped export with their status and rating", async () => {
    const { games, skipped } = parseWatcharrExport(exportFile);
    expect(skipped).toBe(1);
    const res = await request(app).post("/api/watcharr/import").send({ games });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ received: 3, added: 2, existing: 1, notFound: 0 });
    // Exact IGDB id from the export, planned game stays wanted.
    expect(quickAddGameByTitle).toHaveBeenCalledWith(
      "u1",
      "Celeste",
      expect.objectContaining({ status: "wanted", igdbId: 26226, strict: true })
    );
    // A played game is created with its curated status and rating in one step.
    expect(quickAddGameByTitle).toHaveBeenCalledWith(
      "u1",
      "Hades",
      expect.objectContaining({ status: "completed", userRating: 9.5, igdbId: 113112 })
    );
    expect(storage.updateGame).not.toHaveBeenCalled();
  });

  it("rejects an invalid body", async () => {
    const res = await request(app)
      .post("/api/watcharr/import")
      .send({ games: [{ title: "X", status: "bogus" }] });
    expect(res.status).toBe(400);
  });

  it("imports a game whose title matches one in the library but whose IGDB id differs", async () => {
    const res = await request(app)
      .post("/api/watcharr/import")
      .send({ games: [{ title: "Already Here", igdbId: 2, status: "completed" }] });
    expect(res.body).toMatchObject({ added: 1, existing: 0 });
  });

  it("skips one failing entry, keeps the rest, and stops after repeated failures", async () => {
    (quickAddGameByTitle as Mock)
      .mockResolvedValueOnce({ outcome: "added", game: { id: "a", title: "A", igdbId: 11 } })
      .mockRejectedValueOnce(new Error("bad row"))
      .mockResolvedValueOnce({ outcome: "added", game: { id: "c", title: "C", igdbId: 13 } })
      .mockRejectedValue(new Error("IGDB 503"));
    const games = ["A", "B", "C", "D", "E", "F", "G"].map((title, i) => ({
      title,
      igdbId: 11 + i,
      status: "wanted",
    }));
    const res = await request(app).post("/api/watcharr/import").send({ games });
    expect(res.status).toBe(200);
    // A and C saved, B failed alone; D, E, F failed in a row, so G was not reached.
    expect(res.body).toMatchObject({ added: 2, notFound: 0, failed: 4, unfinished: 1 });
  });

  it("rejects a rating that is not a half step", async () => {
    const res = await request(app)
      .post("/api/watcharr/import")
      .send({ games: [{ title: "X", status: "wanted", rating: 9.25 }] });
    expect(res.status).toBe(400);
  });
});
