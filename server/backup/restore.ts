import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { dialect } from "../db.js";
import { TABLE_ORDER } from "../db/table-order.js";
import { logger } from "../logger.js";
import {
  CONFIG_ENTRY,
  SCREENSHOTS_PREFIX,
  SQLITE_DB_ENTRY,
  createBackup,
  getBackupState,
  getBundledMigrationCount,
  readSqliteMigrations,
} from "./backup-service.js";
import { getRestoreDir } from "./paths.js";
import {
  applyAuxiliaryFiles,
  applyScreenshots,
  clearPendingRestore,
  readPendingRestore,
  writeRestoreResult,
  writePendingRestore,
} from "./restore-boot.js";
import { importTables, isNdjsonEntry, ndjsonFileName } from "./table-io.js";
import { BACKUP_FORMAT_VERSION, type BackupManifest } from "./types.js";
import { extractZip, listZipEntries, readZipText } from "./zip-utils.js";
import { createHash } from "node:crypto";

/** A problem with the archive itself, safe to show to the user. */
export class RestoreError extends Error {}

function allowedEntry(name: string): boolean {
  return (
    name === SQLITE_DB_ENTRY ||
    name === CONFIG_ENTRY ||
    (name.startsWith(SCREENSHOTS_PREFIX) && name.length > SCREENSHOTS_PREFIX.length) ||
    isNdjsonEntry(name)
  );
}

/** A missing table file would be read as an empty table and wipe the current one. */
function assertManifestComplete(manifest: BackupManifest): void {
  const listed = new Set(manifest.files.map((f) => f.path));
  if (dialect === "postgres") {
    for (const table of TABLE_ORDER) {
      if (!listed.has(ndjsonFileName(table))) {
        throw new RestoreError(`The backup is incomplete: ${ndjsonFileName(table)} is missing`);
      }
    }
  } else if (!listed.has(SQLITE_DB_ENTRY)) {
    throw new RestoreError("The backup is incomplete: the database file is missing");
  }
}

function parseManifest(raw: string): BackupManifest {
  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(raw) as BackupManifest;
  } catch {
    throw new RestoreError("manifest.json is not valid JSON");
  }
  if (manifest.formatVersion !== BACKUP_FORMAT_VERSION || !Array.isArray(manifest.files)) {
    throw new RestoreError("This is not a backup this version of Questarr can read");
  }
  if (manifest.dialect !== dialect) {
    throw new RestoreError(
      `This backup was made on ${manifest.dialect}, but Questarr is running on ${dialect}. ` +
        "Restoring across database engines is not supported."
    );
  }
  const bundled = getBundledMigrationCount();
  if (manifest.migrations?.applied > bundled) {
    throw new RestoreError(
      `This backup comes from a newer Questarr (${manifest.appVersion}). Update Questarr first.`
    );
  }
  // A SQLite file is migrated forward on start. A Postgres export is inserted into the
  // already-migrated schema, so data-moving migrations would never run on it.
  if (dialect === "postgres" && manifest.migrations?.applied !== bundled) {
    throw new RestoreError(
      `This Postgres backup was made by Questarr ${manifest.appVersion}, a different version. ` +
        "Restore it with that version, then update."
    );
  }
  for (const f of manifest.files) {
    if (!allowedEntry(f.path)) {
      throw new RestoreError(`Unexpected file in the backup: ${f.path}`);
    }
  }
  assertManifestComplete(manifest);
  return manifest;
}

async function sha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    fs.createReadStream(file)
      .on("data", (c) => hash.update(c))
      .on("end", () => resolve())
      .on("error", reject);
  });
  return hash.digest("hex");
}

/** Check an archive without extracting anything. */
export async function inspectBackup(zipPath: string): Promise<BackupManifest> {
  let manifest: BackupManifest;
  try {
    // listZipEntries rejects traversal, symlinks and absurd sizes up front.
    const entries = await listZipEntries(zipPath);
    if (!entries.some((e) => e.name === "manifest.json")) {
      throw new RestoreError("Not a Questarr backup: manifest.json is missing");
    }
    manifest = parseManifest(await readZipText(zipPath, "manifest.json"));
    const present = new Set(entries.map((e) => e.name));
    for (const f of manifest.files) {
      if (!present.has(f.path)) throw new RestoreError(`The backup is missing ${f.path}`);
    }
  } catch (err) {
    if (err instanceof RestoreError) throw err;
    throw new RestoreError(`Cannot read the archive: ${(err as Error).message}`);
  }
  return manifest;
}

/** The staged backup's manifest, plus whether the safety copy of the current state has media. */
export type StagedRestore = BackupManifest & { safetyCopyIncludesMedia: boolean };

/**
 * Validate a backup, snapshot the current data, and stage the backup for the next start.
 * Nothing live is touched: the swap happens at boot (SQLite) or right after migrations
 * (Postgres).
 */
export function stageRestore(zipPath: string, source: string): Promise<StagedRestore> {
  // One at a time: each run clears the shared staging directory before it extracts.
  const run = stagingQueue.then(() => stageRestoreLocked(zipPath, source));
  stagingQueue = run.catch(() => undefined);
  return run;
}

let stagingQueue: Promise<unknown> = Promise.resolve();

async function verifyStagedChecksums(manifest: BackupManifest, staging: string): Promise<void> {
  for (const f of manifest.files) {
    const file = path.join(staging, f.path);
    const stat = await fs.promises.stat(file).catch(() => null);
    if (!stat || stat.size !== f.size || (await sha256(file)) !== f.sha256) {
      throw new RestoreError(`Checksum mismatch on ${f.path}: the backup is corrupt`);
    }
  }
}

function probeStagedSqlite(staging: string): void {
  let probe: Database.Database;
  try {
    probe = new Database(path.join(staging, SQLITE_DB_ENTRY), { readonly: true });
  } catch {
    throw new RestoreError("The database inside the backup cannot be opened");
  }
  try {
    const check = probe.pragma("integrity_check", { simple: true });
    if (check !== "ok") throw new RestoreError("The database inside the backup is corrupt");
    if (readSqliteMigrations(probe).applied > getBundledMigrationCount()) {
      throw new RestoreError("This backup comes from a newer Questarr. Update Questarr first.");
    }
    if (!probe.prepare("SELECT 1 FROM sqlite_master WHERE name = 'users'").get()) {
      throw new RestoreError("The database inside the backup is not a Questarr database");
    }
  } finally {
    probe.close();
  }
}

async function stageRestoreLocked(zipPath: string, source: string): Promise<StagedRestore> {
  // An accepted restore must survive: staging another would wipe its files first.
  if (readPendingRestore()) {
    throw new RestoreError(
      "A restore is already waiting for the next start. Restart Questarr to apply it first."
    );
  }
  const manifest = await inspectBackup(zipPath);
  const staging = getRestoreDir();
  let safetyCopyIncludesMedia: boolean;
  await fs.promises.rm(staging, { recursive: true, force: true });
  await fs.promises.mkdir(staging, { recursive: true, mode: 0o700 });
  try {
    const wanted = new Set(manifest.files.map((f) => f.path));
    try {
      await extractZip(zipPath, staging, (name) => wanted.has(name));
    } catch (err) {
      throw new RestoreError(`Cannot extract the archive: ${(err as Error).message}`);
    }
    await verifyStagedChecksums(manifest, staging);
    if (dialect === "sqlite") probeStagedSqlite(staging);

    // Safety net before anything can be overwritten: if this fails, the restore stops here.
    try {
      safetyCopyIncludesMedia = (await createBackup("pre-restore")).manifest.includesScreenshots;
    } catch (err) {
      if (getBackupState().running) {
        throw new RestoreError("A backup is running. Try again when it finishes.");
      }
      throw err;
    }

    writePendingRestore({
      formatVersion: 1,
      dialect,
      stagedAt: new Date().toISOString(),
      source,
      manifest,
    });
  } catch (err) {
    await fs.promises.rm(staging, { recursive: true, force: true });
    throw err;
  }
  logger.info({ source }, "Restore staged; it applies at the next start");
  return { ...manifest, safetyCopyIncludesMedia };
}

/** Postgres: replace the tables with the staged export. Call after migrations have run. */
export async function applyPendingPostgresRestore(): Promise<boolean> {
  const pending = readPendingRestore();
  if (!pending || pending.dialect !== "postgres" || dialect !== "postgres") return false;
  let undoAuxiliary: (() => void) | null = null;
  try {
    // Files first: if they fail nothing in the database has changed, and if the import
    // fails afterwards the previous config.yaml is put back.
    undoAuxiliary = applyAuxiliaryFiles();
    const counts = await importTables(getRestoreDir());
    logger.info(
      {
        source: pending.source,
        tables: TABLE_ORDER.length,
        rows: Object.values(counts).reduce((a, b) => a + b, 0),
      },
      "Restored the database from a backup"
    );
    const warning = applyScreenshots();
    writeRestoreResult({ ok: true, at: new Date().toISOString(), source: pending.source, warning });
    return true;
  } catch (err) {
    undoAuxiliary?.();
    logger.error({ err }, "Restore failed; the database was left unchanged");
    writeRestoreResult({
      ok: false,
      at: new Date().toISOString(),
      source: pending.source,
      error: (err as Error).message.slice(0, 300),
    });
    return false;
  } finally {
    clearPendingRestore();
  }
}
