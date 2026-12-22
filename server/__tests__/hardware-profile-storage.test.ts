import { describe, it, expect, beforeEach, vi } from "vitest";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { randomUUID } from "crypto";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { users } from "../../shared/schema";
import type { DatabaseStorage } from "../storage";

describe("DatabaseStorage hardware profiles", () => {
  let storage: DatabaseStorage;
  let userId: string;

  beforeEach(async () => {
    process.env.SQLITE_DB_PATH = ":memory:";
    vi.resetModules();
    const { db } = await import("../db.js");
    storage = (await import("../storage.js")).storage as DatabaseStorage;
    await migrate(db as BetterSQLite3Database<Record<string, unknown>>, {
      migrationsFolder: "migrations",
    });
    userId = randomUUID();
    await db.insert(users).values({ id: userId, username: `u_${userId}`, passwordHash: "x" });
  });

  const base = {
    kind: "custom",
    presetKey: null,
    cpuName: null,
    gpuName: null,
    ramMb: null,
    vramMb: null,
    diskFreeMb: null,
    os: null,
    isDefaultFilter: false,
  };

  it("keeps a single default profile whichever way it is set", async () => {
    const a = await storage.createHardwareProfile({
      ...base,
      userId,
      name: "A",
      isDefaultFilter: true,
    });
    const b = await storage.createHardwareProfile({ ...base, userId, name: "B" });
    expect(a.isDefaultFilter).toBe(true);
    expect(b.isDefaultFilter).toBe(false);

    const promoted = await storage.updateHardwareProfile(b.id, userId, { isDefaultFilter: true });
    expect(promoted?.isDefaultFilter).toBe(true);
    const profiles = await storage.getHardwareProfiles(userId);
    expect(profiles.filter((p) => p.isDefaultFilter).map((p) => p.name)).toEqual(["B"]);

    await storage.updateHardwareProfile(b.id, userId, { ramMb: 8192 });
    expect((await storage.getHardwareProfile(b.id, userId))?.isDefaultFilter).toBe(true);
    expect(
      await storage.updateHardwareProfile(b.id, "someone-else", { name: "X" })
    ).toBeUndefined();
    expect(await storage.deleteHardwareProfile(a.id, userId)).toBe(true);
  });

  it("leaves the current default alone when the promotion target is gone", async () => {
    const a = await storage.createHardwareProfile({
      ...base,
      userId,
      name: "A",
      isDefaultFilter: true,
    });
    const b = await storage.createHardwareProfile({ ...base, userId, name: "B" });
    await storage.deleteHardwareProfile(b.id, userId);
    const promote = (
      storage as unknown as {
        makeDefaultProfile(userId: string, id: string): Promise<unknown>;
      }
    ).makeDefaultProfile(userId, b.id);
    expect(await promote).toBeUndefined();
    expect((await storage.getHardwareProfile(a.id, userId))?.isDefaultFilter).toBe(true);
  });

  it("reports a profile deleted before its promotion instead of a stale row", async () => {
    vi.spyOn(
      storage as unknown as { makeDefaultProfile(): Promise<undefined> },
      "makeDefaultProfile"
    ).mockResolvedValue(undefined);
    await expect(
      storage.createHardwareProfile({ ...base, userId, name: "A", isDefaultFilter: true })
    ).rejects.toThrow("deleted while being saved");

    const b = await storage.createHardwareProfile({ ...base, userId, name: "B" });
    expect(
      await storage.updateHardwareProfile(b.id, userId, { isDefaultFilter: true })
    ).toBeUndefined();
    vi.restoreAllMocks();
  });
});
