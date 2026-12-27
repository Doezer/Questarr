import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

const { markOwned } = vi.hoisted(() => ({ markOwned: vi.fn() }));

vi.mock("../library-ownership.js", () => ({ markOwnedFromLibrary: markOwned }));
vi.mock("../logger.js", () => ({ routesLogger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { ownershipSyncHandler } from "../routes/ownership-sync.js";

function appWith(settings: { enabled: boolean }, list: () => Promise<Set<number>>) {
  const app = express();
  app.use((req, _res, next) => {
    req.user = { id: "u1" } as Express.User;
    next();
  });
  app.post(
    "/sync-owned",
    ownershipSyncHandler(
      "Retrom",
      "retrom",
      async () => settings,
      list,
      () => true
    )
  );
  return app;
}

beforeEach(() => vi.clearAllMocks());

describe("ownershipSyncHandler", () => {
  it("answers 409 while the integration is disabled", async () => {
    const list = vi.fn();
    const res = await request(appWith({ enabled: false }, list)).post("/sync-owned");
    expect(res.status).toBe(409);
    expect(list).not.toHaveBeenCalled();
  });

  it("lists the ids and returns what was marked for the signed-in user", async () => {
    markOwned.mockResolvedValue({ reported: 2, matched: 1, marked: 1 });
    const ids = new Set([1, 2]);
    const res = await request(appWith({ enabled: true }, async () => ids)).post("/sync-owned");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ reported: 2, matched: 1, marked: 1 });
    expect(markOwned).toHaveBeenCalledWith("u1", "retrom", ids, expect.any(Function));
  });

  it("answers 502 with the reason when the library cannot be read", async () => {
    const res = await request(
      appWith({ enabled: true }, async () => {
        throw new Error("Could not reach Retrom");
      })
    ).post("/sync-owned");
    expect(res.status).toBe(502);
    expect(res.body.error).toBe("Could not reach Retrom");
  });
});
