import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  utimesSync,
  statSync,
} from "fs";
import { tmpdir } from "os";
import path from "path";
import { crc32 } from "zlib";
import { createHash } from "crypto";

const { cfg, rows, filesStore, notifications } = vi.hoisted(() => ({
  cfg: new Map<string, string>(),
  rows: new Map<string, Record<string, unknown>>(),
  filesStore: [] as Array<Record<string, unknown>>,
  notifications: [] as Array<Record<string, unknown>>,
}));
vi.mock("../storage.js", () => ({
  storage: {
    getSystemConfig: vi.fn(async (k: string) => cfg.get(k)),
    setSystemConfig: vi.fn(async (k: string, v: string) => void cfg.set(k, v)),
    getAllGameFiles: vi.fn(async () => filesStore),
    getFileIntegrity: vi.fn(async () => [...rows.values()]),
    upsertFileIntegrity: vi.fn(async (row: { gameFileId: string }) => {
      rows.set(row.gameFileId, row);
    }),
    getGame: vi.fn(async (id: string) => ({ id, title: "Game", userId: "u1" })),
    getUserSettings: vi.fn(async () => undefined),
    addNotification: vi.fn(async (n: Record<string, unknown>) => {
      notifications.push(n);
      return { ...n, userId: "u1" };
    }),
  },
}));
vi.mock("../logger.js", () => {
  const l = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => l };
  return { routesLogger: l };
});
vi.mock("../socket.js", () => ({ notifyUser: vi.fn() }));
vi.mock("../apprise.js", () => ({ appriseClient: { send: vi.fn() } }));

import { parseChecksumFile, findExpectedChecksum } from "../integrity-checksums.js";
import { findMissingParts } from "../integrity-archives.js";
import { checkGameFile, runIntegrityCheck, aggregateStatus } from "../integrity-checker.js";
import type { GameFile } from "../../shared/schema.js";

let dir: string;
const context = () => ({ bytesPerSecond: 0, checksumCache: new Map() });
function gameFile(name: string, id = name): GameFile {
  return {
    id,
    gameId: "g1",
    downloadId: null,
    originalName: name,
    storedName: name,
    category: "main",
    categoryOverridden: false,
    filePath: path.join(dir, name),
    fileSize: null,
    createdAt: null,
  };
}
const crcHex = (buf: Buffer) => (crc32(buf) >>> 0).toString(16).padStart(8, "0");

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "integrity-"));
  cfg.clear();
  rows.clear();
  filesStore.length = 0;
  notifications.length = 0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("checksum file parsing", () => {
  it("reads SFV entries and skips comments", () => {
    const map = parseChecksumFile("; made by x\ngame.iso  DEADBEEF\n", "crc32");
    expect(map.get("game.iso")).toEqual({ algorithm: "crc32", digest: "deadbeef" });
  });
  it("reads md5sum style entries in text and binary mode", () => {
    const md5 = "d41d8cd98f00b204e9800998ecf8427e";
    const map = parseChecksumFile(`${md5} *a.bin\n${md5}  b.bin\nnot a line`, "md5");
    expect([...map.keys()]).toEqual(["a.bin", "b.bin"]);
  });
  it("skips digests of the wrong length", () => {
    expect(parseChecksumFile("abcd  a.bin", "sha256").size).toBe(0);
  });
});

describe("split archive gaps", () => {
  it("finds a missing .partNN.rar volume", () => {
    const names = ["g.part01.rar", "g.part03.rar"];
    expect(findMissingParts("g.part01.rar", names)).toEqual([2]);
  });
  it("finds a missing .rNN volume and accepts a full set", () => {
    expect(findMissingParts("g.rar", ["g.rar", "g.r00", "g.r02"])).toEqual([2]);
    expect(findMissingParts("g.rar", ["g.rar", "g.r00", "g.r01"])).toEqual([]);
  });
  it("finds a missing numbered 7z volume", () => {
    expect(findMissingParts("g.7z.001", ["g.7z.001", "g.7z.003"])).toEqual([2]);
  });
});

describe("checkGameFile", () => {
  it("verifies a file against its SFV", async () => {
    const data = Buffer.from("hello world");
    writeFileSync(path.join(dir, "game.bin"), data);
    writeFileSync(path.join(dir, "game.sfv"), `game.bin ${crcHex(data)}\n`);
    const result = await checkGameFile(gameFile("game.bin"), undefined, context());
    expect(result).toMatchObject({ status: "ok", source: "sidecar" });
  });

  it("flags a file whose SHA256 file disagrees", async () => {
    writeFileSync(path.join(dir, "game.bin"), "hello world");
    const wrong = createHash("sha256").update("other").digest("hex");
    writeFileSync(path.join(dir, "SHA256SUMS.sha256"), `${wrong} *game.bin\n`);
    const result = await checkGameFile(gameFile("game.bin"), undefined, context());
    expect(result.status).toBe("corrupt");
    expect(result.detail).toContain("mismatch");
  });

  it("records a baseline, then catches a silent change that keeps size and date", async () => {
    const full = path.join(dir, "game.bin");
    writeFileSync(full, "aaaa");
    const first = await checkGameFile(gameFile("game.bin"), undefined, context());
    expect(first).toMatchObject({ status: "ok", source: "baseline" });
    const stored = { ...first, checkedAt: new Date() } as never;
    const before = statSync(full);
    writeFileSync(full, "aaab");
    utimesSync(full, before.atime, before.mtime);
    const second = await checkGameFile(gameFile("game.bin"), stored, context());
    expect(second.status).toBe("corrupt");
    expect(second.checksum).toBe(first.checksum);
  });

  it("re-baselines a file that was legitimately modified", async () => {
    const full = path.join(dir, "game.bin");
    writeFileSync(full, "aaaa");
    const first = await checkGameFile(gameFile("game.bin"), undefined, context());
    writeFileSync(full, "longer content now");
    const second = await checkGameFile(
      gameFile("game.bin"),
      { ...first, checkedAt: new Date() } as never,
      context()
    );
    expect(second.status).toBe("ok");
    expect(second.checksum).not.toBe(first.checksum);
  });

  it("reports a file that left the disk", async () => {
    const result = await checkGameFile(gameFile("gone.bin"), undefined, context());
    expect(result.status).toBe("missing");
  });

  it("reports a truncated zip and a split archive with a missing part", async () => {
    writeFileSync(path.join(dir, "cut.zip"), Buffer.from("PK\x03\x04 not finished"));
    expect((await checkGameFile(gameFile("cut.zip"), undefined, context())).status).toBe(
      "incomplete"
    );
    writeFileSync(path.join(dir, "g.part01.rar"), "x");
    writeFileSync(path.join(dir, "g.part03.rar"), "x");
    const split = await checkGameFile(gameFile("g.part01.rar"), undefined, context());
    expect(split.status).toBe("incomplete");
    expect(split.detail).toContain("2");
  });
});

describe("unreadable files", () => {
  it("keeps the recorded baseline when the file cannot be read", async () => {
    writeFileSync(path.join(dir, "game.bin"), "aaaa");
    const first = await checkGameFile(gameFile("game.bin"), undefined, context());
    const stored = { ...first, checkedAt: new Date() } as never;
    mkdirSync(path.join(dir, "sub")); // a directory is not a regular file
    const result = await checkGameFile(
      gameFile("sub"),
      { ...(stored as object), gameFileId: "sub" } as never,
      context()
    );
    expect(result.status).toBe("unverifiable");
    expect(result.checksum).toBe(first.checksum);
  });
});

describe("aggregateStatus", () => {
  it("returns the worst status", () => {
    expect(aggregateStatus(["ok", "missing", "corrupt"])).toBe("corrupt");
    expect(aggregateStatus([])).toBeNull();
  });
});

describe("runIntegrityCheck", () => {
  it("notifies once when a game turns corrupt, not on every later run", async () => {
    writeFileSync(path.join(dir, "game.bin"), "hello");
    writeFileSync(path.join(dir, "game.sfv"), "game.bin 00000000\n");
    filesStore.push(gameFile("game.bin"));
    const first = await runIntegrityCheck();
    expect(first).toMatchObject({ checked: 1, problems: 1 });
    expect(notifications).toHaveLength(1);
    await runIntegrityCheck();
    expect(notifications).toHaveLength(1);
  });
});

describe("review follow-ups", () => {
  it("parses a long SFV line in linear time and keeps names with spaces", () => {
    const hostile = `${"a ".repeat(50_000)}zzzz`;
    const started = Date.now();
    expect(parseChecksumFile(hostile, "crc32").size).toBe(0);
    expect(Date.now() - started).toBeLessThan(500);
    const map = parseChecksumFile("my game.iso  DEADBEEF", "crc32");
    expect(map.get("my game.iso")?.digest).toBe("deadbeef");
  });

  it("does not merge file names that differ only in case", async () => {
    writeFileSync(path.join(dir, "Game.bin"), "a");
    writeFileSync(path.join(dir, "game.bin"), "b");
    writeFileSync(path.join(dir, "x.sfv"), "Game.bin 11111111\ngame.bin 22222222\n");
    expect((await findExpectedChecksum(path.join(dir, "Game.bin")))?.digest).toBe("11111111");
    expect((await findExpectedChecksum(path.join(dir, "game.bin")))?.digest).toBe("22222222");
  });

  it("reports gaps without expanding a huge part number", () => {
    const started = Date.now();
    const missing = findMissingParts("g.part01.rar", ["g.part01.rar", "g.part1000000000.rar"]);
    expect(missing).toHaveLength(6);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("requires the numbered volumes and the final zip of a split zip", async () => {
    writeFileSync(path.join(dir, "s.z01"), "x");
    const noZip = await checkGameFile(gameFile("s.z01"), undefined, context());
    expect(noZip.status).toBe("incomplete");
  });

  it("keeps the baseline when an archive turns out incomplete", async () => {
    writeFileSync(path.join(dir, "g.part01.rar"), "x");
    writeFileSync(path.join(dir, "g.part03.rar"), "x");
    const previous = {
      gameFileId: "g.part01.rar",
      gameId: "g1",
      status: "ok",
      source: "baseline",
      checksum: "abc",
      sizeBytes: 1,
      mtimeMs: 1,
      detail: null,
      checkedAt: new Date(0),
    } as never;
    const result = await checkGameFile(gameFile("g.part01.rar"), previous, context());
    expect(result).toMatchObject({ status: "incomplete", checksum: "abc" });
  });

  it("retries a notification that failed to send", async () => {
    const { storage } = await import("../storage.js");
    writeFileSync(path.join(dir, "game.bin"), "hello");
    writeFileSync(path.join(dir, "game.sfv"), "game.bin 00000000\n");
    filesStore.push(gameFile("game.bin"));
    vi.mocked(storage.addNotification).mockRejectedValueOnce(new Error("db down"));
    await runIntegrityCheck();
    expect(notifications).toHaveLength(0);
    await runIntegrityCheck();
    expect(notifications).toHaveLength(1);
  });

  it("does not loop on a zip whose first bytes look like a broken end record", async () => {
    const bytes = Buffer.alloc(30);
    bytes.set([0x50, 0x4b, 0x05, 0x06]);
    bytes.writeUInt16LE(500, 20);
    writeFileSync(path.join(dir, "evil.zip"), bytes);
    const result = await checkGameFile(gameFile("evil.zip"), undefined, context());
    expect(result.status).toBe("incomplete");
  });

  it("refuses the case-insensitive fallback when two files differ only in case", async (ctx) => {
    writeFileSync(path.join(dir, "Game.bin"), "a");
    // On a case-insensitive directory (Windows, default macOS volumes) "game.bin" is the same file.
    if (existsSync(path.join(dir, "game.bin"))) ctx.skip();
    writeFileSync(path.join(dir, "game.bin"), "b");
    writeFileSync(path.join(dir, "x.sfv"), "Game.bin 11111111\n");
    expect(await findExpectedChecksum(path.join(dir, "game.bin"))).toBeNull();
  });

  it("flags a split zip whose end record names volumes that are gone", async () => {
    // A tiny zip with only an end record that claims disk 2.
    const eocd = Buffer.alloc(22);
    eocd.set([0x50, 0x4b, 0x05, 0x06]);
    eocd.writeUInt16LE(2, 4);
    writeFileSync(path.join(dir, "s.zip"), eocd);
    writeFileSync(path.join(dir, "s.z01"), "x");
    const result = await checkGameFile(gameFile("s.zip"), undefined, context());
    expect(result.status).toBe("incomplete");
    expect(result.detail).toContain("2");
  });

  it("keeps notification suppression while a game is only unverifiable", async () => {
    writeFileSync(path.join(dir, "game.bin"), "hello");
    writeFileSync(path.join(dir, "game.sfv"), "game.bin 00000000\n");
    filesStore.push(gameFile("game.bin"));
    await runIntegrityCheck();
    expect(notifications).toHaveLength(1);
    // Swap the file for a directory so the next scan can only say "unverifiable".
    rmSync(path.join(dir, "game.bin"));
    mkdirSync(path.join(dir, "game.bin"));
    await runIntegrityCheck();
    rmSync(path.join(dir, "game.bin"), { recursive: true });
    writeFileSync(path.join(dir, "game.bin"), "hello");
    await runIntegrityCheck();
    expect(notifications).toHaveLength(1);
  });

  it("checks split zips with more than 99 volumes", async () => {
    const eocd = Buffer.alloc(22);
    eocd.set([0x50, 0x4b, 0x05, 0x06]);
    eocd.writeUInt16LE(100, 4);
    writeFileSync(path.join(dir, "big.zip"), eocd);
    const result = await checkGameFile(gameFile("big.zip"), undefined, context());
    expect(result.status).toBe("incomplete");
    expect(result.detail).toContain("1");
  });

  it("does not treat the zip64 disk marker as a volume count", async () => {
    const eocd = Buffer.alloc(22);
    eocd.set([0x50, 0x4b, 0x05, 0x06]);
    eocd.writeUInt16LE(0xffff, 4);
    writeFileSync(path.join(dir, "zip64.zip"), eocd);
    const result = await checkGameFile(gameFile("zip64.zip"), undefined, context());
    expect(result.status).toBe("ok");
  });
  it("accepts a complete two-volume zip whose directory starts on the first volume", async () => {
    // Directory at offset 60000 on disk 0, 10000 bytes long, end record on disk 1.
    const eocd = Buffer.alloc(22);
    eocd.set([0x50, 0x4b, 0x05, 0x06]);
    eocd.writeUInt16LE(1, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt32LE(10_000, 12);
    eocd.writeUInt32LE(60_000, 16);
    writeFileSync(path.join(dir, "two.zip"), eocd);
    writeFileSync(path.join(dir, "two.z01"), "x");
    const result = await checkGameFile(gameFile("two.zip"), undefined, context());
    expect(result.status).toBe("ok");
  });
});
