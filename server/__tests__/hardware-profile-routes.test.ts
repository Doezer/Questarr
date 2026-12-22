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

import router from "../hardware-profile-routes.js";
import { storage } from "../storage.js";

const app = express();
app.use(express.json());
app.use(router);

async function create(body: Record<string, unknown>) {
  return request(app).post("/api/hardware-profiles").send(body);
}

describe("hardware profile routes", () => {
  beforeEach(async () => {
    state.userId = "user-1";
    for (const profile of await storage.getHardwareProfiles("user-1")) {
      await storage.deleteHardwareProfile(profile.id, "user-1");
    }
  });

  it("lists the handheld presets", async () => {
    const res = await request(app).get("/api/hardware-presets");
    expect(res.status).toBe(200);
    expect(res.body.map((p: { key: string }) => p.key)).toContain("steam-deck-oled");
  });

  it("creates a custom profile with defaults", async () => {
    const res = await create({ name: "Desktop", gpuName: "GTX 1060", ramMb: 16384 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      name: "Desktop",
      kind: "custom",
      gpuName: "GTX 1060",
      ramMb: 16384,
      vramMb: null,
      isDefaultFilter: false,
    });
  });

  it("fills hardware values from a preset and lets the user add free disk", async () => {
    const res = await create({ name: "My Deck", presetKey: "steam-deck-lcd", diskFreeMb: 50000 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      kind: "preset",
      presetKey: "steam-deck-lcd",
      ramMb: 16384,
      diskFreeMb: 50000,
      os: "SteamOS",
    });
  });

  it("rejects an unknown preset and invalid values", async () => {
    expect((await create({ name: "X", presetKey: "nope" })).status).toBe(400);
    expect((await create({ name: "X", ramMb: -5 })).status).toBe(400);
    expect((await create({ name: "" })).status).toBe(400);
  });

  it("keeps a single default filter profile", async () => {
    const first = await create({ name: "A", isDefaultFilter: true });
    const second = await create({ name: "B", isDefaultFilter: true });
    expect(second.body.isDefaultFilter).toBe(true);
    const list = await request(app).get("/api/hardware-profiles");
    const byId = new Map(list.body.map((p: { id: string; isDefaultFilter: boolean }) => [p.id, p]));
    expect((byId.get(first.body.id) as { isDefaultFilter: boolean }).isDefaultFilter).toBe(false);
  });

  it("validates the preset on update and derives the kind from it", async () => {
    const { body } = await create({ name: "Rig" });
    const bad = await request(app)
      .patch(`/api/hardware-profiles/${body.id}`)
      .send({ presetKey: "nope" });
    expect(bad.status).toBe(400);
    const ok = await request(app)
      .patch(`/api/hardware-profiles/${body.id}`)
      .send({ presetKey: "rog-ally", kind: "custom" });
    expect(ok.body).toMatchObject({ presetKey: "rog-ally", kind: "preset" });
    const cleared = await request(app)
      .patch(`/api/hardware-profiles/${body.id}`)
      .send({ presetKey: null });
    expect(cleared.body).toMatchObject({ presetKey: null, kind: "custom" });
    const ignored = await create({ name: "Forged", kind: "preset" });
    expect(ignored.body.kind).toBe("custom");
  });

  it("updates, deletes and enforces ownership", async () => {
    const { body } = await create({ name: "Laptop" });
    const patched = await request(app)
      .patch(`/api/hardware-profiles/${body.id}`)
      .send({ ramMb: 8192 });
    expect(patched.status).toBe(200);
    expect(patched.body.ramMb).toBe(8192);
    expect(patched.body.name).toBe("Laptop");

    expect((await request(app).patch(`/api/hardware-profiles/${body.id}`).send({})).status).toBe(
      400
    );

    state.userId = "user-2";
    expect((await request(app).get("/api/hardware-profiles")).body).toEqual([]);
    expect((await request(app).delete(`/api/hardware-profiles/${body.id}`)).status).toBe(404);

    state.userId = "user-1";
    expect((await request(app).delete(`/api/hardware-profiles/${body.id}`)).status).toBe(204);
    expect((await request(app).delete(`/api/hardware-profiles/${body.id}`)).status).toBe(404);
  });
});
