import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

const { markOwned } = vi.hoisted(() => ({ markOwned: vi.fn() }));

vi.mock("../library-ownership.js", () => ({ markOwnedFromLibrary: markOwned }));
vi.mock("../logger.js", () => ({ routesLogger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { ownershipSyncHandler } from "../routes/ownership-sync.js";

function appWith(
  settings: { enabled: boolean; url?: string },
  list: () => Promise<Set<number>>,
  readNow: () => Promise<{ enabled: boolean; url?: string }> = async () => settings,
  same: () => boolean = () => true,
  expectedKeys: string[] = []
) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: "u1" } as Express.User;
    next();
  });
  app.post(
    "/sync-owned",
    ownershipSyncHandler("Retrom", "retrom", readNow, list, same, expectedKeys as never[])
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

  it("re-checks the settings under the lock and refuses a disabled or replaced source", async () => {
    markOwned.mockResolvedValue({ reported: 0, matched: 0, marked: 0 });
    // The first read admits the request; the read under the lock is the one that changes.
    const check = async (same: () => boolean, later: { enabled: boolean }) => {
      markOwned.mockClear();
      let reads = 0;
      const readNow = async () => (reads++ === 0 ? { enabled: true } : later);
      await request(appWith({ enabled: true }, async () => new Set([1]), readNow, same)).post(
        "/sync-owned"
      );
      const stillAuthorized = markOwned.mock.calls[0]?.[3] as () => Promise<boolean>;
      return stillAuthorized();
    };
    expect(await check(() => true, { enabled: true })).toBe(true);
    expect(await check(() => true, { enabled: false })).toBe(false);
    expect(await check(() => false, { enabled: true })).toBe(false);
  });

  it("refuses a request whose expected source is not the saved one, before listing anything", async () => {
    const list = vi.fn(async () => new Set([1]));
    const app = appWith(
      { enabled: true, url: "http://b" },
      list,
      async () => ({ enabled: true, url: "http://b" }),
      () => true,
      ["url"]
    );
    const stale = await request(app).post("/sync-owned").send({ url: "http://a" });
    expect(stale.status).toBe(409);
    expect(list).not.toHaveBeenCalled();
    markOwned.mockResolvedValue({ reported: 1, matched: 0, marked: 0 });
    const fresh = await request(app).post("/sync-owned").send({ url: "http://b" });
    expect(fresh.status).toBe(200);
    expect(list).toHaveBeenCalledTimes(1);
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
