import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import express from "express";

const GAME = "11111111-1111-4111-8111-111111111111";
const { storageMock, checker } = vi.hoisted(() => ({
  storageMock: {
    getFileIntegrity: vi.fn(),
    getAllGameFiles: vi.fn(),
    getUserGames: vi.fn(),
    getGame: vi.fn(),
    getGameFiles: vi.fn(),
    updateGameStatus: vi.fn(),
  },
  checker: {
    interval: 0,
    throttle: 50,
    running: false,
    runIntegrityCheck: vi.fn(async () => ({ checked: 0, problems: 0, cancelled: false })),
  },
}));
vi.mock("../storage.js", () => ({ storage: storageMock }));
vi.mock("../logger.js", () => ({
  routesLogger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock("../middleware.js", async () => {
  const { validationResult } = await import("express-validator");
  return {
    validateRequest: (req: express.Request, res: express.Response, next: express.NextFunction) => {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: "invalid" });
      return next();
    },
  };
});
vi.mock("../integrity-checker.js", () => {
  const order = ["corrupt", "incomplete", "missing", "unverifiable", "ok"];
  return {
    INTEGRITY_INTERVALS_MINUTES: [0, 1440, 10080, 43200],
    INTEGRITY_THROTTLES_MB_S: [0, 10, 25, 50, 100],
    aggregateStatus: (list: string[]) => order.find((s) => list.includes(s)) ?? null,
    needsRepair: (s: string | null) => s === "corrupt" || s === "incomplete" || s === "missing",
    getIntegrityIntervalMinutes: vi.fn(async () => checker.interval),
    getIntegrityThrottleMbPerSecond: vi.fn(async () => checker.throttle),
    getIntegrityLastRunAt: vi.fn(async () => 1_000),
    setIntegrityIntervalMinutes: vi.fn(async (m: number) => void (checker.interval = m)),
    setIntegrityThrottleMbPerSecond: vi.fn(async (m: number) => void (checker.throttle = m)),
    getIntegrityProgress: vi.fn(() => ({
      running: checker.running,
      total: 0,
      done: 0,
      currentFile: null,
      startedAt: null,
    })),
    cancelIntegrityRun: vi.fn(),
    runIntegrityCheck: checker.runIntegrityCheck,
  };
});

import { integrityRouter } from "../routes/integrity.js";

function app() {
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => {
    (req as unknown as { user: { id: string } }).user = { id: "u1" };
    next();
  });
  a.use("/api/integrity", integrityRouter);
  return a;
}
const row = (id: string, status: string, gameId = GAME) => ({
  gameFileId: id,
  gameId,
  status,
  source: "sidecar",
  checksum: null,
  sizeBytes: 1,
  mtimeMs: 1,
  detail: status === "ok" ? null : "bad",
  checkedAt: new Date(1_000),
});
const file = (id: string) => ({
  id,
  gameId: GAME,
  storedName: `${id}.bin`,
  filePath: `/x/${id}.bin`,
});

beforeEach(() => {
  vi.clearAllMocks();
  checker.interval = 0;
  checker.throttle = 50;
  checker.running = false;
  storageMock.getGame.mockResolvedValue({ id: GAME, userId: "u1", title: "Game" });
});

describe("integrity routes", () => {
  it("summarises counts and lists problem games", async () => {
    storageMock.getFileIntegrity.mockResolvedValue([row("a", "ok"), row("b", "corrupt")]);
    storageMock.getAllGameFiles.mockResolvedValue([file("a"), file("b")]);
    storageMock.getUserGames.mockResolvedValue([{ id: GAME, title: "Game" }]);
    const res = await request(app()).get("/api/integrity");
    expect(res.status).toBe(200);
    expect(res.body.counts.corrupt).toBe(1);
    expect(res.body.problems).toHaveLength(1);
    expect(res.body.problems[0]).toMatchObject({ title: "Game", status: "corrupt" });
    expect(res.body.problems[0].files).toHaveLength(1);
  });

  it("saves valid settings and rejects invalid ones", async () => {
    const ok = await request(app())
      .put("/api/integrity/settings")
      .send({ intervalMinutes: 10080, throttleMbPerSecond: 25 });
    expect(ok.body).toEqual({ intervalMinutes: 10080, throttleMbPerSecond: 25 });
    expect(
      (await request(app()).put("/api/integrity/settings").send({ intervalMinutes: 7 })).status
    ).toBe(400);
    expect(
      (await request(app()).put("/api/integrity/settings").send({ throttleMbPerSecond: 3 })).status
    ).toBe(400);
  });

  it("starts a run, refuses a second one and cancels", async () => {
    expect((await request(app()).post("/api/integrity/run")).status).toBe(202);
    expect(checker.runIntegrityCheck).toHaveBeenCalled();
    checker.running = true;
    expect((await request(app()).post("/api/integrity/run")).status).toBe(409);
    expect((await request(app()).post("/api/integrity/cancel")).body).toEqual({ cancelled: true });
  });

  it("returns per-file results for one game", async () => {
    storageMock.getGameFiles.mockResolvedValue([file("a"), file("b")]);
    storageMock.getFileIntegrity.mockResolvedValue([row("a", "incomplete")]);
    const res = await request(app()).get(`/api/integrity/games/${GAME}`);
    expect(res.body).toMatchObject({ status: "incomplete", needsRepair: true, unchecked: 1 });
  });

  it("refuses another user's game", async () => {
    storageMock.getGame.mockResolvedValue({ id: GAME, userId: "someone-else" });
    expect((await request(app()).get(`/api/integrity/games/${GAME}`)).status).toBe(403);
    storageMock.getGame.mockResolvedValue(undefined);
    expect((await request(app()).get(`/api/integrity/games/${GAME}`)).status).toBe(404);
    expect((await request(app()).get("/api/integrity/games/not-a-uuid")).status).toBe(400);
  });

  it("repairs a corrupted game by setting it to wanted, and refuses a healthy one", async () => {
    storageMock.getFileIntegrity.mockResolvedValue([row("a", "corrupt")]);
    storageMock.updateGameStatus.mockResolvedValue({ id: GAME, status: "wanted" });
    const res = await request(app()).post(`/api/integrity/games/${GAME}/repair`);
    expect(res.status).toBe(200);
    expect(storageMock.updateGameStatus).toHaveBeenCalledWith(GAME, { status: "wanted" });
    storageMock.getFileIntegrity.mockResolvedValue([row("a", "ok")]);
    expect((await request(app()).post(`/api/integrity/games/${GAME}/repair`)).status).toBe(409);
  });
});
