import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const { store, mockStorage, safeFetchMock } = vi.hoisted(() => {
  const store = new Map<string, string>();
  return {
    store,
    mockStorage: {
      getSystemConfig: vi.fn(async (key: string) => store.get(key)),
      getSystemConfigs: vi.fn(async (keys: string[]) => keys.map((key) => store.get(key))),
      setSystemConfigBatch: vi.fn(async (entries: { key: string; value: string }[]) => {
        for (const { key, value } of entries) store.set(key, value);
      }),
    },
    safeFetchMock: vi.fn(),
  };
});

vi.mock("../storage.js", () => ({ storage: mockStorage }));
vi.mock("../ssrf.js", () => ({ safeFetch: safeFetchMock }));
vi.mock("../credential-crypto.js", () => ({
  encryptCredential: async (value: string) => `enc:${value}`,
  decryptCredential: async (value: string) => value.replace(/^enc:/, ""),
}));
vi.mock("../middleware.js", () => ({
  sensitiveEndpointLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import {
  findGameVaultSource,
  gameVaultBaseName,
  gameVaultClient,
  placeInGameVault,
  readGameVaultSettings,
  requestGameVaultSyncAfterImport,
  writeGameVaultSettings,
} from "../gamevault.js";
import { gameVaultRouter } from "../routes/gamevault.js";
import { logger } from "../logger.js";

const CREDS = { url: "http://gv.lan:8080", username: "admin", password: "pw" };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let tmp: string;
let library: string;
let files: string;

async function write(rel: string, content = "data") {
  const full = path.join(tmp, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content);
}

beforeEach(async () => {
  vi.resetAllMocks();
  store.clear();
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "gv-"));
  library = path.join(tmp, "library", "PC", "Minecraft");
  files = path.join(tmp, "gv-files");
  await fs.mkdir(library, { recursive: true });
  await fs.mkdir(files, { recursive: true });
});
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

describe("naming", () => {
  it("follows GameVault's convention and drops empty parts", () => {
    expect(gameVaultBaseName({ title: "Minecraft", version: "1.12", year: "2011-11-18" })).toBe(
      "Minecraft (v1.12) (2011)"
    );
    expect(gameVaultBaseName({ title: "Minecraft", version: "v1.12", year: "2011" })).toBe(
      "Minecraft (v1.12) (2011)"
    );
    expect(gameVaultBaseName({ title: "Minecraft", version: null, year: "2011" })).toBe(
      "Minecraft (2011)"
    );
    expect(gameVaultBaseName({ title: "Half-Life: Alyx", version: "1", year: null })).toBe(
      "Half-Life_ Alyx (v1)"
    );
  });
});

describe("finding the file to place", () => {
  it("finds one archive, also one folder down", async () => {
    await write("library/PC/Minecraft/sub/game.7z");
    await write("library/PC/Minecraft/readme.txt");
    const result = await findGameVaultSource(library);
    expect(result).toMatchObject({ kind: "file", extension: ".7z" });
  });

  it("counts only the wanted extension when asked, so a zip next to an installer is found", async () => {
    await write("library/PC/Minecraft/game.zip");
    await write("library/PC/Minecraft/setup.exe");
    expect(await findGameVaultSource(library)).toMatchObject({ kind: "ambiguous" });
    expect(await findGameVaultSource(library, ".zip")).toMatchObject({
      kind: "file",
      extension: ".zip",
    });
    await write("library/PC/Minecraft/other.zip");
    expect(await findGameVaultSource(library, ".zip")).toMatchObject({ kind: "ambiguous" });
  });

  it("reads compound extensions", async () => {
    await write("library/PC/Minecraft/game.tar.gz");
    expect(await findGameVaultSource(library)).toMatchObject({ extension: ".tar.gz" });
  });

  it("refuses multi-part archives, several candidates and extracted games", async () => {
    await write("library/PC/Minecraft/g.part1.rar");
    await write("library/PC/Minecraft/g.part2.rar");
    expect(await findGameVaultSource(library)).toMatchObject({ kind: "multipart" });
    await fs.rm(library, { recursive: true });
    await write("library/PC/Minecraft/a.zip");
    await write("library/PC/Minecraft/b.zip");
    expect(await findGameVaultSource(library)).toMatchObject({ kind: "ambiguous" });
    await fs.rm(library, { recursive: true });
    await write("library/PC/Minecraft/data/level.dat");
    expect(await findGameVaultSource(library)).toMatchObject({ kind: "none" });
  });

  it("accepts a standalone archive imported as a file", async () => {
    await write("library/PC/Minecraft/Game.v1.zip");
    expect(await findGameVaultSource(path.join(library, "Game.v1.zip"))).toMatchObject({
      kind: "file",
      extension: ".zip",
    });
  });

  it("takes a lone installer, but not an executable next to its data files", async () => {
    await write("library/PC/Minecraft/setup.exe");
    await write("library/PC/Minecraft/release.nfo");
    await write("library/PC/Minecraft/.DS_Store");
    expect(await findGameVaultSource(library)).toMatchObject({ kind: "file", extension: ".exe" });
    await write("library/PC/Minecraft/data.bin");
    expect(await findGameVaultSource(library)).toMatchObject({ kind: "none" });
  });

  it("does not mistake readable folders two levels down for unreadable ones", async () => {
    await write("library/PC/Minecraft/game.zip");
    await write("library/PC/Minecraft/Extras/Manual/manual.pdf");
    expect(await findGameVaultSource(library)).toMatchObject({ kind: "file", extension: ".zip" });
  });

  it("ignores symbolic links", async () => {
    await write("outside/secret.zip");
    await fs.symlink(path.join(tmp, "outside/secret.zip"), path.join(library, "link.zip"));
    expect(await findGameVaultSource(library)).toMatchObject({ kind: "none" });
  });
});

describe("placement", () => {
  const game = () => ({ title: "Minecraft", version: "1.12", year: "2011", libraryPath: library });

  it("copies when the file system answers a hardlink with an unexpected error", async () => {
    await write("library/PC/Minecraft/release-name-GOG.zip", "zipdata");
    const link = vi
      .spyOn(fs, "link")
      .mockRejectedValueOnce(Object.assign(new Error("no links"), { code: "EOPNOTSUPP" }));
    const outcome = await placeInGameVault({ filesFolder: files, placement: "hardlink" }, game());
    link.mockRestore();
    expect(outcome).toMatchObject({ placed: true, method: "copy" });
  });

  it("hardlinks the archive under GameVault's name", async () => {
    await write("library/PC/Minecraft/release-name-GOG.zip", "zipdata");
    const outcome = await placeInGameVault({ filesFolder: files, placement: "hardlink" }, game());
    expect(outcome).toMatchObject({ placed: true, method: "hardlink" });
    const target = path.join(files, "Minecraft (v1.12) (2011).zip");
    expect(await fs.readFile(target, "utf8")).toBe("zipdata");
    const [a, b] = await Promise.all([
      fs.stat(target),
      fs.stat(path.join(library, "release-name-GOG.zip")),
    ]);
    expect(a.ino).toBe(b.ino);
  });

  it("copies when asked, and never overwrites", async () => {
    await write("library/PC/Minecraft/a.zip", "one");
    const first = await placeInGameVault({ filesFolder: files, placement: "copy" }, game());
    expect(first).toMatchObject({ placed: true, method: "copy" });
    await write("library/PC/Minecraft/a.zip", "two");
    const second = await placeInGameVault({ filesFolder: files, placement: "copy" }, game());
    expect(second).toMatchObject({
      placed: false,
      reason: expect.stringContaining("already exists"),
    });
    expect(await fs.readFile(path.join(files, "Minecraft (v1.12) (2011).zip"), "utf8")).toBe("one");
  });

  it("publishes exclusively and keeps an existing archive when links are unsupported", async () => {
    await write("library/PC/Minecraft/a.zip", "new");
    await write("gv-files/Minecraft (v1.12) (2011).zip", "existing");
    const link = vi
      .spyOn(fs, "link")
      .mockRejectedValue(Object.assign(new Error("no links"), { code: "EOPNOTSUPP" }));
    const outcome = await placeInGameVault({ filesFolder: files, placement: "copy" }, game());
    link.mockRestore();
    expect(outcome).toMatchObject({ placed: false, reason: expect.stringContaining("exists") });
    expect(await fs.readFile(path.join(files, "Minecraft (v1.12) (2011).zip"), "utf8")).toBe(
      "existing"
    );
    await fs.rm(path.join(files, "Minecraft (v1.12) (2011).zip"));
    const spy = vi
      .spyOn(fs, "link")
      .mockRejectedValue(Object.assign(new Error("no links"), { code: "EOPNOTSUPP" }));
    const placed = await placeInGameVault({ filesFolder: files, placement: "copy" }, game());
    spy.mockRestore();
    expect(placed).toMatchObject({ placed: true, method: "copy" });
    expect(await fs.readFile(path.join(files, "Minecraft (v1.12) (2011).zip"), "utf8")).toBe("new");
    expect(await fs.readdir(files)).toEqual(["Minecraft (v1.12) (2011).zip"]);
  });

  it("never deletes an existing archive when the copy fails", async () => {
    await write("library/PC/Minecraft/a.zip", "new");
    await write("gv-files/Minecraft (v1.12) (2011).zip", "existing");
    const copy = vi
      .spyOn(fs, "copyFile")
      .mockRejectedValueOnce(Object.assign(new Error("gone"), { code: "ENOENT" }));
    const outcome = await placeInGameVault({ filesFolder: files, placement: "copy" }, game());
    copy.mockRestore();
    expect(outcome.placed).toBe(false);
    expect(await fs.readFile(path.join(files, "Minecraft (v1.12) (2011).zip"), "utf8")).toBe(
      "existing"
    );
    expect(await fs.readdir(files)).toEqual(["Minecraft (v1.12) (2011).zip"]);
  });

  it("explains an unusable files folder", async () => {
    await write("library/PC/Minecraft/a.zip");
    expect(await placeInGameVault({ filesFolder: "", placement: "copy" }, game())).toMatchObject({
      placed: false,
    });
    expect(
      await placeInGameVault({ filesFolder: path.join(tmp, "missing"), placement: "copy" }, game())
    ).toMatchObject({ placed: false, reason: expect.stringContaining("not reachable") });
  });
});

describe("settings", () => {
  it("defaults, trims, and encrypts the password", async () => {
    expect(await readGameVaultSettings()).toMatchObject({
      enabled: false,
      password: null,
      placement: "hardlink",
      syncAfterImport: true,
    });
    await writeGameVaultSettings({ url: " http://g// ", password: "secret", placement: "copy" });
    expect(store.get("gamevault.password")).toBe("enc:secret");
    expect(await readGameVaultSettings()).toMatchObject({
      url: "http://g",
      password: "secret",
      placement: "copy",
    });
  });
});

describe("client", () => {
  it("sends Basic auth, and reindexes with PUT", async () => {
    safeFetchMock.mockResolvedValue(json([]));
    await gameVaultClient.reindex(CREDS);
    const [url, init] = safeFetchMock.mock.calls[0];
    expect(url).toBe("http://gv.lan:8080/api/games/reindex");
    expect(init.method).toBe("PUT");
    expect(init.headers.Authorization).toBe(`Basic ${Buffer.from("admin:pw").toString("base64")}`);
    expect(init.timeoutMs).toBe(120_000);
  });

  it("explains rejections and non-administrators", async () => {
    safeFetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(gameVaultClient.reindex(CREDS)).rejects.toThrow(/username or password/);
    safeFetchMock.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await expect(gameVaultClient.reindex(CREDS)).rejects.toThrow(/administrator/);
    safeFetchMock.mockResolvedValueOnce(json({ username: "bob", role: 1 }));
    await expect(gameVaultClient.testConnection(CREDS)).rejects.toThrow(/administrator/);
    safeFetchMock.mockResolvedValueOnce(json({ username: "admin", role: 3 }));
    await expect(gameVaultClient.testConnection(CREDS)).resolves.toBe("admin");
    safeFetchMock.mockResolvedValueOnce(json({ username: "mystery" }));
    await expect(gameVaultClient.testConnection(CREDS)).rejects.toThrow(/role/);
    safeFetchMock.mockRejectedValueOnce(new Error("refused"));
    await expect(gameVaultClient.reindex(CREDS)).rejects.toThrow(/Could not reach/);
  });
});

describe("post-import sync", () => {
  const configure = (extra: Record<string, string> = {}) => {
    const base: Record<string, string> = {
      enabled: "true",
      url: "http://gv.lan:8080",
      username: "admin",
      password: "enc:pw",
      filesFolder: files,
      placement: "copy",
      syncAfterImport: "true",
    };
    for (const [key, value] of Object.entries({ ...base, ...extra }))
      store.set(`gamevault.${key}`, value);
  };
  const game = () => ({ title: "Minecraft", version: "1.12", year: "2011", libraryPath: library });

  it("places the archive, then reindexes", async () => {
    configure();
    await write("library/PC/Minecraft/a.zip");
    safeFetchMock.mockResolvedValue(json([]));
    requestGameVaultSyncAfterImport(game());
    await vi.waitFor(() => expect(safeFetchMock).toHaveBeenCalled());
    expect(await fs.readdir(files)).toEqual(["Minecraft (v1.12) (2011).zip"]);
  });

  it("does not reindex when nothing could be placed", async () => {
    configure();
    await write("library/PC/Minecraft/data/level.dat");
    requestGameVaultSyncAfterImport(game());
    await vi.waitFor(() => expect(mockStorage.getSystemConfigs).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(safeFetchMock).not.toHaveBeenCalled();
    expect(await fs.readdir(files)).toEqual([]);
  });

  it("does nothing when disabled, switched off, or without game details", async () => {
    await write("library/PC/Minecraft/a.zip");
    for (const values of [{ enabled: "false" }, { syncAfterImport: "false" }]) {
      store.clear();
      configure(values);
      mockStorage.getSystemConfigs.mockClear();
      requestGameVaultSyncAfterImport(game());
      await vi.waitFor(() => expect(mockStorage.getSystemConfigs).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(await fs.readdir(files)).toEqual([]);
    }
    requestGameVaultSyncAfterImport(undefined);
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it("never publishes a replacement's archive under the older release's metadata", async () => {
    configure();
    await write("library/PC/Minecraft/a.zip", "release 1");
    safeFetchMock.mockResolvedValue(json([]));
    // Release 1's publish is in flight when release 2 replaces its archive and is requested.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    mockStorage.getSystemConfigs.mockImplementationOnce(async (keys: string[]) => {
      await gate;
      return keys.map((key) => store.get(key));
    });
    requestGameVaultSyncAfterImport(game());
    await write("library/PC/Minecraft/a.zip", "release 2");
    requestGameVaultSyncAfterImport({ ...game(), version: "2.0" });
    release();
    await vi.waitFor(() => expect(safeFetchMock).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await fs.readdir(files)).toEqual(["Minecraft (v2.0) (2011).zip"]);
    expect(await fs.readFile(path.join(files, "Minecraft (v2.0) (2011).zip"), "utf8")).toBe(
      "release 2"
    );
  });

  it("withdraws a publish that was replaced while it was placing", async () => {
    configure();
    await write("library/PC/Minecraft/a.zip", "release 1");
    safeFetchMock.mockResolvedValue(json([]));
    const placing = fs.copyFile.bind(fs);
    // Hold the copy of release 1 so release 2 is requested while it runs.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const spy = vi.spyOn(fs, "copyFile").mockImplementationOnce(async (...args) => {
      await gate;
      return placing(...args);
    });
    requestGameVaultSyncAfterImport(game());
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    await write("library/PC/Minecraft/a.zip", "release 2");
    requestGameVaultSyncAfterImport({ ...game(), version: "2.0" });
    release();
    await vi.waitFor(() => expect(safeFetchMock).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await fs.readdir(files)).toEqual(["Minecraft (v2.0) (2011).zip"]);
    spy.mockRestore();
  });

  it("does not let an import of another folder with the same title supersede a publish", async () => {
    configure();
    const other = path.join(tmp, "library", "Switch", "Minecraft");
    await write("library/PC/Minecraft/a.zip", "pc");
    await write("library/Switch/Minecraft/b.zip", "switch");
    safeFetchMock.mockResolvedValue(json([]));
    requestGameVaultSyncAfterImport(game());
    requestGameVaultSyncAfterImport({ ...game(), version: "2.0", libraryPath: other });
    await vi.waitFor(() => expect(safeFetchMock).toHaveBeenCalledTimes(2));
    expect((await fs.readdir(files)).sort()).toEqual([
      "Minecraft (v1.12) (2011).zip",
      "Minecraft (v2.0) (2011).zip",
    ]);
  });

  it("never publishes a later replacement under a queued import's metadata", async () => {
    configure();
    await write("library/PC/Minecraft/a.zip", "release A");
    safeFetchMock.mockResolvedValue(json([]));
    const placing = fs.copyFile.bind(fs);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    // Publish A is busy placing when import B is queued behind it and import C replaces the archive.
    const spy = vi.spyOn(fs, "copyFile").mockImplementationOnce(async (...args) => {
      await gate;
      return placing(...args);
    });
    requestGameVaultSyncAfterImport({ ...game(), version: "A" });
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    await write("library/PC/Minecraft/a.zip", "release B!");
    const stat = vi.spyOn(fs, "stat");
    const seen = stat.mock.calls.length;
    requestGameVaultSyncAfterImport({ ...game(), version: "B" });
    // B captures its archive right away, while A is still placing: wait until it has read it.
    await vi.waitFor(() =>
      expect(stat.mock.calls.slice(seen).some(([target]) => String(target).endsWith("a.zip"))).toBe(
        true
      )
    );
    await Promise.all(stat.mock.results.slice(seen).map((r) => r.value));
    stat.mockRestore();
    await write("library/PC/Minecraft/a.zip", "release C, much longer");
    // B refuses to publish: the archive is no longer the one its import produced.
    const warn = vi.spyOn(logger, "warn");
    release();
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(expect.anything(), expect.stringContaining("changed after"))
    );
    spy.mockRestore();
    warn.mockRestore();
    for (const name of await fs.readdir(files)) {
      expect(await fs.readFile(path.join(files, name), "utf8")).not.toBe("release C, much longer");
    }
  });

  it("withdraws a publish whose archive changed while it was being placed", async () => {
    configure({ placement: "hardlink" });
    await write("library/PC/Minecraft/a.zip", "release 1");
    safeFetchMock.mockResolvedValue(json([]));
    const linking = fs.link.bind(fs);
    const spy = vi.spyOn(fs, "link").mockImplementationOnce(async (...args) => {
      await linking(...args);
      await write("library/PC/Minecraft/a.zip", "release 2, replaced after placing");
    });
    const info = vi.spyOn(logger, "info");
    requestGameVaultSyncAfterImport(game());
    await vi.waitFor(() =>
      expect(info).toHaveBeenCalledWith(expect.anything(), expect.stringContaining("Withdrew"))
    );
    expect(await fs.readdir(files)).toEqual([]);
    expect(safeFetchMock).not.toHaveBeenCalled();
    spy.mockRestore();
    info.mockRestore();
  });

  it("publishes when the files folder sits inside the game folder", async () => {
    const inside = path.join(library, "vault");
    await fs.mkdir(inside, { recursive: true });
    configure({ filesFolder: inside });
    await write("library/PC/Minecraft/a.zip", "release 1");
    safeFetchMock.mockResolvedValue(json([]));
    requestGameVaultSyncAfterImport(game());
    await vi.waitFor(() => expect(safeFetchMock).toHaveBeenCalled());
    expect(await fs.readdir(inside)).toEqual(["Minecraft (v1.12) (2011).zip"]);
  });

  it("withdraws a publish whose source went missing and stayed missing", async () => {
    configure({ placement: "hardlink" });
    await write("library/PC/Minecraft/a.zip", "release 1");
    safeFetchMock.mockResolvedValue(json([]));
    const linking = fs.link.bind(fs);
    const spy = vi.spyOn(fs, "link").mockImplementationOnce(async (...args) => {
      await linking(...args);
      await fs.rm(path.join(library, "a.zip"), { force: true });
    });
    const info = vi.spyOn(logger, "info");
    requestGameVaultSyncAfterImport(game());
    await vi.waitFor(
      () =>
        expect(info).toHaveBeenCalledWith(expect.anything(), expect.stringContaining("Withdrew")),
      { timeout: 4000 }
    );
    expect(await fs.readdir(files)).toEqual([]);
    expect(safeFetchMock).not.toHaveBeenCalled();
    spy.mockRestore();
    info.mockRestore();
  });

  it("publishes a re-import when an earlier copy sits in a files folder inside the game folder", async () => {
    const inside = path.join(library, "vault");
    await fs.mkdir(inside, { recursive: true });
    configure({ filesFolder: inside });
    await write("library/PC/Minecraft/vault/Minecraft (v1.11) (2011).zip", "old copy");
    await write("library/PC/Minecraft/a.zip", "release 2");
    safeFetchMock.mockResolvedValue(json([]));
    requestGameVaultSyncAfterImport(game());
    await vi.waitFor(() => expect(safeFetchMock).toHaveBeenCalled());
    expect((await fs.readdir(inside)).sort()).toEqual([
      "Minecraft (v1.11) (2011).zip",
      "Minecraft (v1.12) (2011).zip",
    ]);
  });

  it("publishes an archive that sits only inside the files folder", async () => {
    const inside = path.join(library, "vault");
    await fs.mkdir(inside, { recursive: true });
    configure({ filesFolder: inside });
    await write("library/PC/Minecraft/vault/a.zip", "release 1");
    safeFetchMock.mockResolvedValue(json([]));
    requestGameVaultSyncAfterImport(game());
    await vi.waitFor(() => expect(safeFetchMock).toHaveBeenCalled());
    expect(await fs.readdir(inside)).toContain("Minecraft (v1.12) (2011).zip");
  });

  it("leaves a file in place that is not the one the publish created", async () => {
    configure({ placement: "hardlink" });
    await write("library/PC/Minecraft/a.zip", "release 1");
    safeFetchMock.mockResolvedValue(json([]));
    const target = path.join(files, "Minecraft (v1.12) (2011).zip");
    // The game folder is read three times: at the request, when placing, and on the recheck after
    // placing. On the recheck the importer has moved things aside and the new release's own archive
    // has taken the target's name.
    const reading = fs.lstat.bind(fs);
    let reads = 0;
    const lstat = vi.spyOn(fs, "lstat").mockImplementation((async (
      p: Parameters<typeof fs.lstat>[0]
    ) => {
      if (String(p) === library && ++reads === 3) {
        await fs.rm(target);
        await fs.writeFile(target, "the new release's only copy");
        await write("library/PC/Minecraft/a.zip", "release 2, replaced after placing");
      }
      return reading(p);
    }) as typeof fs.lstat);
    const warn = vi.spyOn(logger, "warn");
    requestGameVaultSyncAfterImport(game());
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining("Left a GameVault")
      )
    );
    expect(await fs.readFile(target, "utf8")).toBe("the new release's only copy");
    expect(safeFetchMock).not.toHaveBeenCalled();
    lstat.mockRestore();
    warn.mockRestore();
  });

  it("leaves a file in place that took the name right after the link", async () => {
    configure({ placement: "hardlink" });
    await write("library/PC/Minecraft/a.zip", "release 1");
    safeFetchMock.mockResolvedValue(json([]));
    const target = path.join(files, "Minecraft (v1.12) (2011).zip");
    const linking = fs.link.bind(fs);
    const spy = vi.spyOn(fs, "link").mockImplementationOnce(async (...args) => {
      await linking(...args);
      // Another file takes the name before its identity is recorded, and the source changes too.
      await fs.rm(target);
      await fs.writeFile(target, "the new release's only copy");
      await write("library/PC/Minecraft/a.zip", "release 2, replaced after placing");
    });
    const warn = vi.spyOn(logger, "warn");
    requestGameVaultSyncAfterImport(game());
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining("Left a GameVault")
      )
    );
    expect(await fs.readFile(target, "utf8")).toBe("the new release's only copy");
    expect(safeFetchMock).not.toHaveBeenCalled();
    spy.mockRestore();
    warn.mockRestore();
  });

  it("reads placed-file identities with exact (bigint) numbers", async () => {
    configure({ placement: "hardlink" });
    await write("library/PC/Minecraft/a.zip", "release 1");
    safeFetchMock.mockResolvedValue(json([]));
    const reading = fs.lstat.bind(fs);
    const calls: unknown[] = [];
    const lstat = vi.spyOn(fs, "lstat").mockImplementation(((
      p: Parameters<typeof fs.lstat>[0],
      options?: unknown
    ) => {
      if (String(p).startsWith(files)) calls.push(options);
      return (reading as (...a: unknown[]) => unknown)(p, options);
    }) as unknown as typeof fs.lstat);
    requestGameVaultSyncAfterImport(game());
    await vi.waitFor(() => expect(safeFetchMock).toHaveBeenCalled());
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((o) => (o as { bigint?: boolean } | undefined)?.bigint === true)).toBe(true);
    lstat.mockRestore();
  });

  it("leaves a placed file in place when its identity cannot be read", async () => {
    configure({ placement: "hardlink" });
    await write("library/PC/Minecraft/a.zip", "release 1");
    safeFetchMock.mockResolvedValue(json([]));
    const target = path.join(files, "Minecraft (v1.12) (2011).zip");
    const reading = fs.lstat.bind(fs);
    const lstat = vi
      .spyOn(fs, "lstat")
      .mockImplementation(((p: Parameters<typeof fs.lstat>[0]) =>
        String(p) === target ? Promise.reject(new Error("EIO")) : reading(p)) as typeof fs.lstat);
    const linking = fs.link.bind(fs);
    const spy = vi.spyOn(fs, "link").mockImplementationOnce(async (...args) => {
      await linking(...args);
      await write("library/PC/Minecraft/a.zip", "release 2, replaced after placing");
    });
    const warn = vi.spyOn(logger, "warn");
    requestGameVaultSyncAfterImport(game());
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining("Left a GameVault")
      )
    );
    expect(await fs.readdir(files)).toEqual(["Minecraft (v1.12) (2011).zip"]);
    expect(safeFetchMock).not.toHaveBeenCalled();
    lstat.mockRestore();
    spy.mockRestore();
    warn.mockRestore();
  });

  it("publishes a re-import when an earlier copy in the files folder cannot be read", async () => {
    const inside = path.join(library, "vault");
    await fs.mkdir(inside, { recursive: true });
    configure({ filesFolder: inside });
    await write("library/PC/Minecraft/vault/Minecraft (v1.11) (2011).zip", "old copy");
    await write("library/PC/Minecraft/a.zip", "release 2");
    safeFetchMock.mockResolvedValue(json([]));
    const reading = fs.stat.bind(fs);
    const stat = vi
      .spyOn(fs, "stat")
      .mockImplementation(((p: Parameters<typeof fs.stat>[0]) =>
        String(p).endsWith("(v1.11) (2011).zip")
          ? Promise.reject(new Error("ENOENT"))
          : reading(p)) as typeof fs.stat);
    requestGameVaultSyncAfterImport(game());
    await vi.waitFor(() => expect(safeFetchMock).toHaveBeenCalled());
    stat.mockRestore();
    expect(await fs.readdir(inside)).toContain("Minecraft (v1.12) (2011).zip");
  });

  it("never throws when GameVault is down", async () => {
    configure();
    await write("library/PC/Minecraft/a.zip");
    safeFetchMock.mockRejectedValue(new Error("down"));
    requestGameVaultSyncAfterImport(game());
    await vi.waitFor(() => expect(safeFetchMock).toHaveBeenCalled());
  });
});

describe("routes", () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { user: { id: string } }).user = { id: "u1" };
    next();
  });
  app.use("/api/settings/gamevault", gameVaultRouter);

  it("hides the password, keeps it on the placeholder, and validates input", async () => {
    store.set("gamevault.password", "enc:pw");
    store.set("gamevault.url", "http://gv.lan:8080");
    store.set("gamevault.username", "root");
    const res = await request(app).get("/api/settings/gamevault").expect(200);
    expect(res.body.password).toBe("********");
    await request(app)
      .post("/api/settings/gamevault")
      .send({ password: "********", username: "root", placement: "copy" })
      .expect(200);
    expect(store.get("gamevault.password")).toBe("enc:pw");
    expect(store.get("gamevault.placement")).toBe("copy");
    await request(app).post("/api/settings/gamevault").send({ url: "http://evil:1" }).expect(400);
    await request(app).post("/api/settings/gamevault").send({ username: "ad:min" }).expect(400);
    // The saved password is not carried over to another account.
    await request(app)
      .post("/api/settings/gamevault")
      .send({ username: "other", password: "********" })
      .expect(400);
    await request(app).post("/api/settings/gamevault/test").send({ username: "other" }).expect(400);
    await request(app)
      .post("/api/settings/gamevault")
      .send({ filesFolder: "relative/x" })
      .expect(400);
    await request(app).post("/api/settings/gamevault").send({ placement: "move" }).expect(400);
    await request(app).post("/api/settings/gamevault").send({ extra: 1 }).expect(400);
  });

  it("tests typed credentials and checks the files folder", async () => {
    safeFetchMock.mockResolvedValueOnce(json({ username: "admin", role: 3 }));
    const res = await request(app)
      .post("/api/settings/gamevault/test")
      .send({ url: "http://g.lan:8080/", username: "admin", password: "x", filesFolder: files })
      .expect(200);
    expect(res.body).toMatchObject({ success: true, username: "admin", filesFolderOk: true });
    expect(safeFetchMock.mock.calls[0][0]).toBe("http://g.lan:8080/api/users/me");
    safeFetchMock.mockResolvedValueOnce(json({ username: "admin", role: 3 }));
    const missing = await request(app)
      .post("/api/settings/gamevault/test")
      .send({
        url: "http://g.lan:8080",
        username: "admin",
        password: "x",
        filesFolder: path.join(tmp, "nope"),
      })
      .expect(200);
    expect(missing.body.filesFolderOk).toBe(false);
    safeFetchMock.mockRejectedValueOnce(new Error("refused"));
    await request(app)
      .post("/api/settings/gamevault/test")
      .send({ url: "http://g.lan:8080", username: "admin", password: "x" })
      .expect(502);
    await request(app).post("/api/settings/gamevault/test").send({ url: "  " }).expect(400);
  });

  it("refuses to send the saved password to a different URL", async () => {
    store.set("gamevault.password", "enc:pw");
    store.set("gamevault.url", "http://gv.lan:8080");
    await request(app)
      .post("/api/settings/gamevault/test")
      .send({ url: "http://evil:1" })
      .expect(400);
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it("refuses a manual reindex while disabled and rejects URLs with a query", async () => {
    await writeGameVaultSettings({ enabled: false, url: "http://gv.lan:8080" });
    safeFetchMock.mockClear();
    await request(app).post("/api/settings/gamevault/reindex").expect(409);
    expect(safeFetchMock).not.toHaveBeenCalled();
    await request(app)
      .post("/api/settings/gamevault")
      .send({ url: "http://gv.lan/#x" })
      .expect(400);
  });
});
