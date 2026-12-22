import { beforeEach, describe, expect, it, vi } from "vitest";

const getGame = vi.fn();

vi.mock("../storage.js", () => ({
  storage: { getGame: (...args: unknown[]) => getGame(...args) },
}));
vi.mock("../logger.js", () => ({
  igdbLogger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  routesLogger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { createGameRefreshHandler } from "../game-refresh.js";
import type { Request, Response } from "express";

function makeRes() {
  const res = { status: vi.fn(), json: vi.fn() };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

const req = { params: { id: "g1" }, user: { id: "u1" } } as unknown as Request;
const options = { failureLog: "failed", failureMessage: "Upstream down" };

beforeEach(() => getGame.mockReset());

describe("createGameRefreshHandler", () => {
  it("returns 404 for a missing game or one owned by someone else", async () => {
    const refresh = vi.fn();
    const handler = createGameRefreshHandler(refresh, options);
    getGame.mockResolvedValueOnce(undefined);
    const missing = makeRes();
    await handler(req, missing as unknown as Response);
    expect(missing.status).toHaveBeenCalledWith(404);
    getGame.mockResolvedValueOnce({ id: "g1", userId: "other", steamAppId: 1 });
    const foreign = makeRes();
    await handler(req, foreign as unknown as Response);
    expect(foreign.status).toHaveBeenCalledWith(404);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("returns 422 when the game has no Steam app id", async () => {
    const refresh = vi.fn();
    getGame.mockResolvedValue({ id: "g1", userId: "u1", steamAppId: null });
    const res = makeRes();
    await createGameRefreshHandler(refresh, options)(req, res as unknown as Response);
    expect(res.status).toHaveBeenCalledWith(422);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("returns the refreshed game", async () => {
    const game = { id: "g1", userId: "u1", steamAppId: 1 };
    const refresh = vi.fn().mockResolvedValue({ ...game, updated: true });
    getGame.mockResolvedValue(game);
    const res = makeRes();
    await createGameRefreshHandler(refresh, options)(req, res as unknown as Response);
    expect(refresh).toHaveBeenCalledWith(game);
    expect(res.json).toHaveBeenCalledWith({ ...game, updated: true });
  });

  it("returns 502 when the refresh throws", async () => {
    getGame.mockResolvedValue({ id: "g1", userId: "u1", steamAppId: 1 });
    const refresh = vi.fn().mockRejectedValue(new Error("boom"));
    const res = makeRes();
    await createGameRefreshHandler(refresh, options)(req, res as unknown as Response);
    expect(res.status).toHaveBeenCalledWith(502);
    expect(res.json).toHaveBeenCalledWith({ error: "Upstream down" });
  });
});
