import { describe, it, expect, beforeEach, vi } from "vitest";
import express from "express";
import request from "supertest";
import type { User } from "../../shared/schema.js";

const state = vi.hoisted(() => ({ userId: "user-1" }));

vi.mock("../auth.js", () => ({
  authenticateToken: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { id: state.userId, username: "tester" } as User;
    next();
  },
}));

vi.mock("../db.js", () => ({ dialect: "sqlite", pool: {}, db: {} }));

vi.mock("../storage.js", async () => {
  const actual = await vi.importActual<typeof import("../storage.js")>("../storage.js");
  return { ...actual, storage: new actual.MemStorage() };
});

import router from "../planned-session-routes.js";
import { storage } from "../storage.js";
import { buildPlannedSessionsIcs } from "../planned-session-ics.js";

const app = express();
app.use(express.json());
app.use(router);

describe("planned session routes", () => {
  let gameId: string;

  beforeEach(async () => {
    state.userId = "user-1";
    for (const session of await storage.getPlannedSessions("user-1")) {
      await storage.deletePlannedSession(session.id, "user-1");
    }
    const game = await storage.addGame({
      userId: "user-1",
      title: "It Takes Two",
      status: "wanted",
    } as Parameters<typeof storage.addGame>[0]);
    gameId = game.id;
  });

  const create = (body: Record<string, unknown> = {}) =>
    request(app)
      .post("/api/planned-sessions")
      .send({ gameId, startsAt: "2027-01-10T19:00:00.000Z", ...body });

  it("creates a session with defaults", async () => {
    const res = await create({ invitees: ["Sam"], notes: "Chapter 3" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      gameId,
      durationMinutes: 120,
      invitees: ["Sam"],
      notes: "Chapter 3",
      reminderMinutes: 60,
    });
  });

  it("stores a custom or disabled reminder and rejects a too short one", async () => {
    expect((await create({ reminderMinutes: 15 })).body.reminderMinutes).toBe(15);
    expect((await create({ reminderMinutes: null })).body.reminderMinutes).toBeNull();
    expect((await create({ reminderMinutes: 1 })).status).toBe(400);
  });

  it("rejects an unknown game and an invalid duration", async () => {
    const other = await create({ gameId: "11111111-1111-4111-8111-111111111111" });
    expect(other.status).toBe(404);
    const bad = await create({ durationMinutes: 1 });
    expect(bad.status).toBe(400);
    expect((await create({ startsAt: null })).status).toBe(400);
    expect((await create({ startsAt: 0 })).status).toBe(400);
  });

  it("filters by range and keeps sessions per user", async () => {
    await create({ startsAt: "2027-01-10T19:00:00.000Z" });
    await create({ startsAt: "2027-03-10T19:00:00.000Z" });
    const res = await request(app)
      .get("/api/planned-sessions")
      .query({ from: "2027-01-01T00:00:00Z", to: "2027-02-01T00:00:00Z" });
    expect(res.body).toHaveLength(1);
    state.userId = "user-2";
    const other = await request(app).get("/api/planned-sessions");
    expect(other.body).toHaveLength(0);
  });

  it("rejects impossible or unsupported range bounds", async () => {
    for (const from of ["2026-02-30", "2026-W52", "garbage"]) {
      const res = await request(app).get("/api/planned-sessions").query({ from });
      expect(res.status).toBe(400);
    }
    const ok = await request(app)
      .get("/api/planned-sessions")
      .query({ from: "2027-01-01", to: "2027-02-01T00:00:00Z" });
    expect(ok.status).toBe(200);
  });

  it("updates and deletes a session", async () => {
    const { body } = await create();
    const patched = await request(app)
      .patch(`/api/planned-sessions/${body.id}`)
      .send({ durationMinutes: 90 });
    expect(patched.body.durationMinutes).toBe(90);
    const empty = await request(app).patch(`/api/planned-sessions/${body.id}`).send({});
    expect(empty.status).toBe(400);
    const del = await request(app).delete(`/api/planned-sessions/${body.id}`);
    expect(del.status).toBe(204);
    const again = await request(app).delete(`/api/planned-sessions/${body.id}`);
    expect(again.status).toBe(404);
  });

  it("exports an .ics event", async () => {
    const { body } = await create({ invitees: ["Sam", "Alex"], notes: "Bring snacks; ok" });
    const res = await request(app).get(`/api/planned-sessions/${body.id}/ics`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/calendar");
    expect(res.text).toContain("DTSTART:20270110T190000Z");
    expect(res.text).toContain("DTEND:20270110T210000Z");
    expect(res.text).toContain("SUMMARY:Play It Takes Two");
    expect(res.text).toContain("Bring snacks\\; ok");
    const all = await request(app).get("/api/planned-sessions/export.ics");
    expect(all.text).toContain("BEGIN:VEVENT");
  });

  it("folds long ics lines", () => {
    const ics = buildPlannedSessionsIcs([
      {
        session: {
          id: "a",
          userId: "u",
          gameId: "g",
          startsAt: new Date("2027-01-01T10:00:00Z"),
          durationMinutes: 60,
          invitees: [],
          notes: "x".repeat(200),
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        game: { title: "T" },
      },
    ]);
    for (const line of ics.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
  });
});
