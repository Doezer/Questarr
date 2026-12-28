import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ZipArchive } from "archiver";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activeTestDialects, setupTestDb, type TestDb } from "./helpers/db-harness.js";

let tmp: string;

vi.mock("../config-loader.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../config-loader.js")>();
  return {
    ...actual,
    configLoader: new Proxy(actual.configLoader, {
      get: (target, prop, receiver) =>
        prop === "getConfigDir"
          ? () => process.env.TEST_CONFIG_DIR
          : Reflect.get(target, prop, receiver),
    }),
  };
});
vi.mock("../socket.js", () => ({ notifyUser: vi.fn() }));

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "questarr-backup-"));
  process.env.TEST_CONFIG_DIR = path.join(tmp, "data");
  process.env.BACKUP_DIR = path.join(tmp, "data", "backups");
  fs.mkdirSync(process.env.TEST_CONFIG_DIR, { recursive: true });
});

afterEach(() => {
  delete process.env.BACKUP_DIR;
  delete process.env.TEST_CONFIG_DIR;
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function zipOf(file: string, entries: Record<string, string>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const out = fs.createWriteStream(file);
    const archive = new ZipArchive();
    out.on("close", () => resolve());
    archive.on("error", reject);
    archive.pipe(out);
    for (const [name, body] of Object.entries(entries)) archive.append(body, { name });
    void archive.finalize();
  });
}

describe("zip safety helpers", () => {
  it("rejects names that could escape the extraction directory", async () => {
    const { isSafeEntryName } = await import("../backup/zip-utils.js");
    for (const bad of ["../x", "a/../../x", "/etc/passwd", "C:/x", "a\\b", "a//b", "./a", "a\0b"]) {
      expect(isSafeEntryName(bad), bad).toBe(false);
    }
    for (const good of ["manifest.json", "database/sqlite.db", "screenshots/g1/a.png"]) {
      expect(isSafeEntryName(good), good).toBe(true);
    }
  });

  it("resolves only well-formed backup names", async () => {
    vi.resetModules();
    process.env.QUESTARR_DB_DRIVER = "pglite";
    const { resolveBackupPath } = await import("../backup/backup-service.js");
    expect(resolveBackupPath("../../etc/passwd")).toBeNull();
    expect(
      resolveBackupPath("questarr_backup_v1.6.0_2026.11.13_10.00.00_manual.zip/../x")
    ).toBeNull();
    expect(resolveBackupPath("questarr_backup_v1.6.0_2026.11.13_10.00.00_manual.zip")).toContain(
      "backups"
    );
  });
});

describe.each(activeTestDialects())("backup and restore on %s", (name) => {
  let t: TestDb;

  beforeEach(async () => {
    if (name === "sqlite") {
      // A real file, so the restore can swap it the way it does at boot.
      process.env.TEST_DB_FILE = path.join(tmp, "data", "sqlite.db");
    }
    t = await setupTestDb(name, process.env.TEST_DB_FILE);
  });

  afterEach(async () => {
    await t?.teardown();
    if (name === "sqlite") {
      // closeDatabase() is a no-op on SQLite, and Windows refuses to delete a file that is
      // still open, so release the handle before the outer hook removes the temp directory.
      const { pool } = await import("../db.js");
      pool.close();
    }
    delete process.env.TEST_DB_FILE;
  });

  async function seed() {
    const { db } = await import("../db.js");
    const tables = await import("../db/tables.js");
    await db
      .insert(tables.users)
      .values({ id: "u1", username: "alice", passwordHash: "hash" } as never);
    await db.insert(tables.games).values({
      id: "g1",
      userId: "u1",
      igdbId: 7346,
      title: "Zelda Breath",
      status: "wanted",
      hidden: true,
      platforms: ["Switch"],
      rating: 97.25,
      addedAt: new Date("2026-01-02T03:04:05.000Z"),
    } as never);
    return { db, tables };
  }

  it("creates an archive with a manifest, checksums and row counts, and lists it", async () => {
    await seed();
    const svc = await import("../backup/backup-service.js");
    const created = await svc.createBackup("manual");

    expect(created.manifest.dialect).toBe(t.dialect === "sqlite" ? "sqlite" : "postgres");
    expect(created.manifest.tables.users).toBe(1);
    expect(created.manifest.tables.games).toBe(1);
    expect(created.manifest.migrations.applied).toBeGreaterThan(0);
    expect(created.manifest.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256))).toBe(true);
    // POSIX permission bits do not exist on Windows.
    if (process.platform !== "win32") {
      expect(fs.statSync(path.join(process.env.BACKUP_DIR!, created.name)).mode & 0o077).toBe(0);
    }

    const list = await svc.listBackups();
    expect(list).toHaveLength(1);
    expect(list[0]!.manifest?.appVersion).toBe(svc.getAppVersion());
    expect(await svc.deleteBackup(created.name)).toBe(true);
    expect(await svc.listBackups()).toHaveLength(0);
  });

  it("does not leave work directories behind and refuses concurrent runs", async () => {
    const svc = await import("../backup/backup-service.js");
    const first = svc.createBackup("manual");
    await expect(svc.createBackup("manual")).rejects.toThrow(/already running/);
    await first;
    const leftovers = fs.readdirSync(process.env.BACKUP_DIR!).filter((f) => f.startsWith(".work"));
    expect(leftovers).toEqual([]);
  });

  it("never overwrites a backup finished in the same second", async () => {
    const svc = await import("../backup/backup-service.js");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-11-13T10:00:00Z"));
      const a = await svc.createBackup("manual");
      const b = await svc.createBackup("manual");
      expect(b.name).not.toBe(a.name);
      expect(svc.resolveBackupPath(b.name)).not.toBeNull();
      expect(await svc.listBackups()).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("prunes old scheduled backups but keeps manual ones and the newest scheduled", async () => {
    const svc = await import("../backup/backup-service.js");
    const dir = process.env.BACKUP_DIR!;
    fs.mkdirSync(dir, { recursive: true });
    const old = Date.now() - 40 * 86_400_000;
    const mk = (stamp: string, kind: string, mtime: number) => {
      const f = path.join(dir, `questarr_backup_v1.0.0_${stamp}_${kind}.zip`);
      fs.writeFileSync(f, "x");
      fs.utimesSync(f, mtime / 1000, mtime / 1000);
      return path.basename(f);
    };
    const oldScheduled = mk("2026.01.01_00.00.00", "scheduled", old);
    const oldestScheduled = mk("2025.12.01_00.00.00", "scheduled", old - 86_400_000);
    const oldManual = mk("2026.01.02_00.00.00", "manual", old);
    const removed = await svc.applyRetention(28);
    expect(removed).toEqual([oldestScheduled]);
    expect(fs.existsSync(path.join(dir, oldScheduled))).toBe(true);
    expect(fs.existsSync(path.join(dir, oldManual))).toBe(true);
  });

  it("round-trips the data through a staged restore", async () => {
    const { db, tables } = await seed();
    // A manual game: no IGDB id, no cover, no metadata.
    await db.insert(tables.games).values({
      id: "g2",
      userId: "u1",
      title: "Not On IGDB",
      source: "manual",
      status: "wanted",
    } as never);
    const svc = await import("../backup/backup-service.js");
    const restore = await import("../backup/restore.js");
    const { eq } = await import("drizzle-orm");
    const created = await svc.createBackup("manual");
    const before = await db.select().from(tables.games);

    // Change the data after the backup.
    await db.delete(tables.games).where(eq(tables.games.id, "g1"));
    await db.delete(tables.games).where(eq(tables.games.id, "g2"));
    await db.delete(tables.users).where(eq(tables.users.id, "u1"));

    await restore.stageRestore(path.join(process.env.BACKUP_DIR!, created.name), created.name);
    // The safety copy of the state being replaced.
    expect((await svc.listBackups()).some((b) => b.kind === "pre-restore")).toBe(true);

    if (name === "sqlite") {
      const { pool } = await import("../db.js");
      pool.close();
      vi.resetModules();
      const boot = await import("../backup/restore-boot.js");
      expect(boot.applyPendingSqliteRestore()).toBe(true);
      const file = new Database(process.env.TEST_DB_FILE!, { readonly: true });
      const rows = file.prepare("SELECT id, title, hidden, igdb_id FROM games ORDER BY id").all();
      file.close();
      expect(rows).toEqual([
        { id: "g1", title: "Zelda Breath", hidden: 1, igdb_id: 7346 },
        { id: "g2", title: "Not On IGDB", hidden: 0, igdb_id: null },
      ]);
      expect(fs.existsSync(`${process.env.TEST_DB_FILE}.pre-restore`)).toBe(true);
      expect(boot.readPendingRestore()).toBeNull();
    } else {
      expect(await restore.applyPendingPostgresRestore()).toBe(true);
      const after = await db.select().from(tables.games);
      expect(after).toEqual(before);
      expect(after[0]!.addedAt).toBeInstanceOf(Date);
    }
  });

  it("keeps media folders parked by a game deletion in the backup", async () => {
    await seed();
    const shots = path.join(process.env.TEST_CONFIG_DIR!, "screenshots");
    const parked = `${"a".repeat(8)}-aaaa-aaaa-aaaa-${"a".repeat(12)}.deleting-${"b".repeat(8)}-bbbb-bbbb-bbbb-${"b".repeat(12)}`;
    fs.mkdirSync(path.join(shots, "g1"), { recursive: true });
    fs.mkdirSync(path.join(shots, parked), { recursive: true });
    fs.writeFileSync(path.join(shots, "g1", "a.png"), "kept");
    fs.writeFileSync(path.join(shots, parked, "b.png"), "parked");
    const svc = await import("../backup/backup-service.js");
    await svc.saveBackupSettings({ ...(await svc.getBackupSettings()), includeScreenshots: true });
    const created = await svc.createBackup("manual");
    const entries = created.manifest.files.map((f) => f.path);
    expect(entries).toContain("screenshots/g1/a.png");
    expect(entries.some((e) => e.includes(".deleting-"))).toBe(true);
  });

  it("fails a backup whose media would exceed the restore limit, instead of saving it", async () => {
    await seed();
    const shots = path.join(process.env.TEST_CONFIG_DIR!, "screenshots", "g1");
    fs.mkdirSync(shots, { recursive: true });
    fs.writeFileSync(path.join(shots, "big.bin"), Buffer.alloc(8 * 1024 * 1024));
    const svc = await import("../backup/backup-service.js");
    // Room for the database, but not for 8 MiB of media.
    const limits = { maxEntries: 1000, maxBytes: 6 * 1024 * 1024 };
    await svc.saveBackupSettings({ ...(await svc.getBackupSettings()), includeScreenshots: true });
    await expect(svc.createBackup("manual", limits)).rejects.toThrow(/refused by Restore/);
    expect(await svc.listBackups()).toEqual([]);
    // Without media the same data fits.
    await svc.saveBackupSettings({ ...(await svc.getBackupSettings()), includeScreenshots: false });
    await expect(svc.createBackup("manual", limits)).resolves.toBeDefined();
  });

  it("never refuses a pre-restore backup for its size, and keeps the media a restore overwrites", async () => {
    await seed();
    const shots = path.join(process.env.TEST_CONFIG_DIR!, "screenshots", "g1");
    fs.mkdirSync(shots, { recursive: true });
    fs.writeFileSync(path.join(shots, "big.bin"), Buffer.alloc(8 * 1024 * 1024));
    fs.writeFileSync(path.join(shots, ".pending-delete"), "x.pdf\n");
    const svc = await import("../backup/backup-service.js");
    await svc.saveBackupSettings({ ...(await svc.getBackupSettings()), includeScreenshots: true });
    const limits = { maxEntries: 1000, maxBytes: 6 * 1024 * 1024 };
    const created = await svc.createBackup("pre-restore", limits);
    expect(created.manifest.includesScreenshots).toBe(true);
    expect(created.manifest.files.map((f) => f.path)).toContain("screenshots/g1/big.bin");
    // The retry list is local state and never goes into a backup, even when media does.
    expect(created.manifest.files.some((f) => f.path.endsWith(".pending-delete"))).toBe(false);
    // Media switched off in the settings is the one case where the safety copy has none.
    await svc.saveBackupSettings({ ...(await svc.getBackupSettings()), includeScreenshots: false });
    const restore = await import("../backup/restore.js");
    const small = await svc.createBackup("manual");
    const staged = await restore.stageRestore(path.join(process.env.BACKUP_DIR!, small.name), "t");
    expect(staged.safetyCopyIncludesMedia).toBe(false);
  });

  it("never restores or keeps a pending-delete list when applying screenshots", async () => {
    const boot = await import("../backup/restore-boot.js");
    const paths = await import("../backup/paths.js");
    const staged = path.join(paths.getRestoreDir(), boot.STAGED_SCREENSHOTS, "g1", "manuals");
    fs.mkdirSync(staged, { recursive: true });
    fs.writeFileSync(path.join(staged, "a.pdf"), "from backup");
    fs.writeFileSync(path.join(staged, ".pending-delete"), "live.pdf\n");
    const live = path.join(paths.getScreenshotsDir(), "g2", "manuals");
    fs.mkdirSync(live, { recursive: true });
    fs.writeFileSync(path.join(live, ".pending-delete"), "old.pdf\n");
    expect(boot.applyScreenshots()).toBeUndefined();
    const shots = paths.getScreenshotsDir();
    expect(fs.readFileSync(path.join(shots, "g1", "manuals", "a.pdf"), "utf8")).toBe("from backup");
    expect(fs.existsSync(path.join(shots, "g1", "manuals", ".pending-delete"))).toBe(false);
    expect(fs.existsSync(path.join(shots, "g2", "manuals", ".pending-delete"))).toBe(false);
    // With no staged media at all, the stale lists are still dropped.
    fs.rmSync(path.join(paths.getRestoreDir(), boot.STAGED_SCREENSHOTS), { recursive: true });
    fs.writeFileSync(path.join(shots, "g1", "manuals", ".pending-delete"), "z.pdf\n");
    expect(boot.applyScreenshots()).toBeUndefined();
    expect(fs.existsSync(path.join(shots, "g1", "manuals", ".pending-delete"))).toBe(false);
  });

  it("refuses a backup from a newer Questarr and a tampered one", async () => {
    await seed();
    const svc = await import("../backup/backup-service.js");
    const restore = await import("../backup/restore.js");
    const created = await svc.createBackup("manual");
    const good = path.join(process.env.BACKUP_DIR!, created.name);

    const manifest = { ...created.manifest, migrations: { applied: 9999, latest: null } };
    const newer = path.join(tmp, "newer.zip");
    await zipOf(newer, { "manifest.json": JSON.stringify(manifest) });
    await expect(restore.stageRestore(newer, "t")).rejects.toThrow(/newer Questarr/);

    const crossDialect = path.join(tmp, "cross.zip");
    await zipOf(crossDialect, {
      "manifest.json": JSON.stringify({
        ...created.manifest,
        dialect: name === "sqlite" ? "postgres" : "sqlite",
      }),
    });
    await expect(restore.stageRestore(crossDialect, "t")).rejects.toThrow(
      /across database engines/
    );

    const tampered = path.join(tmp, "tampered.zip");
    const entry = created.manifest.files[0]!;
    await zipOf(tampered, {
      "manifest.json": JSON.stringify(created.manifest),
      [entry.path]: "not the original bytes",
    });
    // The other entries are missing and the one present has a different hash.
    await expect(restore.stageRestore(tampered, "t")).rejects.toThrow(/missing|corrupt/);

    const notABackup = path.join(tmp, "plain.zip");
    await zipOf(notABackup, { "readme.txt": "hi" });
    await expect(restore.stageRestore(notABackup, "t")).rejects.toThrow(/manifest.json/);

    // Nothing was staged by any of the failures, and the good archive still stages.
    expect(fs.existsSync(path.join(process.env.BACKUP_DIR!, ".restore-pending"))).toBe(false);
    await restore.stageRestore(good, "t");
    // A second staging must not wipe the accepted one.
    await expect(restore.stageRestore(good, "t2")).rejects.toThrow(/already waiting/);
    expect(fs.existsSync(path.join(process.env.BACKUP_DIR!, ".restore-pending"))).toBe(true);
  });

  it("refuses a Postgres backup from an older migration level, but not a SQLite one", async () => {
    if (name !== "pglite") return;
    await seed();
    const svc = await import("../backup/backup-service.js");
    const restore = await import("../backup/restore.js");
    const created = await svc.createBackup("manual");
    const older = path.join(tmp, "older.zip");
    await zipOf(older, {
      "manifest.json": JSON.stringify({
        ...created.manifest,
        migrations: { applied: created.manifest.migrations.applied - 1, latest: null },
      }),
    });
    await expect(restore.stageRestore(older, "t")).rejects.toThrow(/different version/);
  });
});
