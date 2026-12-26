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
import { parseGrouveeExport } from "../../shared/grouvee-import.js";

const csv = [
  "id,name,shelves,rating",
  '1,Hades,"{""Played"": {}}",5',
  '2,Celeste,"{""Wish List"": {}}",',
  '3,Already Here,"{""Backlog"": {}}",',
].join("\n");

describe("POST /api/grouvee/import", () => {
  const app = express().use(express.json()).use(wishlistRoutes);

  beforeEach(() => {
    vi.resetAllMocks();
    (storage.getUserGames as Mock).mockResolvedValue([
      { id: "g9", title: "Already Here", igdbId: 1, status: "owned" },
    ]);
    (quickAddGameByTitle as Mock).mockImplementation(
      async (_u: string, title: string, o: { status: string }) => ({
        outcome: "added",
        game: { id: `new-${title}`, title, status: o.status },
      })
    );
  });

  it("adds games with their status and rating and leaves existing ones alone", async () => {
    const { games } = parseGrouveeExport(csv);
    const res = await request(app).post("/api/grouvee/import").send({ games });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ received: 3, added: 2, existing: 1 });
    expect(quickAddGameByTitle).toHaveBeenCalledWith(
      "u1",
      "Hades",
      expect.objectContaining({ status: "completed", userRating: 10, strict: true })
    );
    expect(quickAddGameByTitle).toHaveBeenCalledWith(
      "u1",
      "Celeste",
      expect.objectContaining({ status: "wanted" })
    );
  });

  it("rejects an invalid body", async () => {
    const res = await request(app)
      .post("/api/grouvee/import")
      .send({ games: [{ title: "X", status: "bogus" }] });
    expect(res.status).toBe(400);
  });
});
