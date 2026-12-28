import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { logger } from "../logger.js";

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
  CHUNK_SIZE,
  findLanCommanderGame,
  lanCommanderClient,
  readLanCommanderSettings,
  requestLanCommanderUploadAfterImport,
  writeLanCommanderSettings,
} from "../lancommander.js";
import { lanCommanderRouter } from "../routes/lancommander.js";

const CREDS = { url: "http://lc.lan:1337", username: "admin", password: "pw" };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let tmp: string;

beforeEach(async () => {
  vi.resetAllMocks();
  store.clear();
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "lc-"));
});
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

describe("settings", () => {
  it("stores the password encrypted and defaults to disabled", async () => {
    expect((await readLanCommanderSettings()).enabled).toBe(false);
    await writeLanCommanderSettings({
      enabled: true,
      url: "http://lc.lan:1337///",
      password: "pw",
    });
    expect(store.get("lancommander.password")).toBe("enc:pw");
    const read = await readLanCommanderSettings();
    expect(read).toMatchObject({ enabled: true, url: "http://lc.lan:1337", password: "pw" });
    expect(read.uploadAfterImport).toBe(true);
  });
});

describe("game matching", () => {
  const games = [
    { id: "1", title: "Quake" },
    { id: "2", title: "Half-Life" },
    { id: "3", title: "Doom" },
    { id: "4", title: "doom" },
  ];
  it("matches a single normalized title and refuses ambiguous or missing ones", () => {
    expect(findLanCommanderGame(games, "QUAKE")?.id).toBe("1");
    expect(findLanCommanderGame(games, "Doom")).toBeNull();
    expect(findLanCommanderGame(games, "Unknown")).toBeNull();
  });
});

describe("client", () => {
  it("logs in with a bearer token and counts games", async () => {
    safeFetchMock
      .mockResolvedValueOnce(json({ accessToken: "tok" }))
      .mockResolvedValueOnce(json([{ id: "1", title: "Quake" }]));
    await expect(lanCommanderClient.testConnection(CREDS)).resolves.toEqual({ games: 1 });
    expect(safeFetchMock.mock.calls[0]?.[0]).toBe("http://lc.lan:1337/api/Auth/Login");
    expect(safeFetchMock.mock.calls[1]?.[1].headers.Authorization).toBe("Bearer tok");
    expect(safeFetchMock.mock.calls[1]?.[1].redirect).toBe("error");
  });

  it("treats HTTP 400 from the login as rejected credentials (LANCommander 2.x)", async () => {
    safeFetchMock.mockResolvedValueOnce(
      json({ error: "AuthenticationFailed", message: "User authentication failed." }, 400)
    );
    await expect(lanCommanderClient.testConnection(CREDS)).rejects.toThrow(
      "LANCommander rejected the username or password"
    );
  });

  it("reports rejected credentials", async () => {
    safeFetchMock.mockResolvedValueOnce(new Response("no", { status: 401 }));
    await expect(lanCommanderClient.testConnection(CREDS)).rejects.toThrow(/rejected/);
  });

  it("uploads in chunks then attaches the archive to the game", async () => {
    const file = path.join(tmp, "Quake.zip");
    await fs.writeFile(file, Buffer.alloc(CHUNK_SIZE + 10, 1));
    safeFetchMock
      .mockResolvedValueOnce(json({ accessToken: "tok" }))
      .mockResolvedValueOnce(json([{ id: "g1", title: "Quake" }]))
      .mockResolvedValueOnce(json({ key: "k1" }))
      .mockResolvedValue(new Response(null, { status: 200 }));
    const outcome = await lanCommanderClient.uploadForGame(CREDS, "Quake", {
      filePath: file,
      version: "1.0",
      changelog: "c",
    });
    expect(outcome.uploaded).toBe(true);
    const urls = safeFetchMock.mock.calls.map((c) => c[0]);
    expect(urls.slice(2)).toEqual([
      "http://lc.lan:1337/api/Upload/Init",
      "http://lc.lan:1337/api/Upload/Chunk",
      "http://lc.lan:1337/api/Upload/Chunk",
      "http://lc.lan:1337/api/Games/UploadArchive",
    ]);
    const second = Buffer.from(safeFetchMock.mock.calls[4]?.[1].body).toString("latin1");
    expect(second).toContain(`name="Start"\r\n\r\n${CHUNK_SIZE}`);
    expect(second).toContain(`name="End"\r\n\r\n${CHUNK_SIZE + 10}`);
    expect(second).toContain(`name="Total"\r\n\r\n${CHUNK_SIZE + 10}`);
    const attach = JSON.parse(safeFetchMock.mock.calls[5]?.[1].body as string);
    expect(attach).toEqual({ Id: "g1", ObjectKey: "k1", Version: "1.0", Changelog: "c" });
  });

  it("refuses to upload an empty archive", async () => {
    const file = path.join(tmp, "Empty.zip");
    await fs.writeFile(file, "");
    safeFetchMock
      .mockResolvedValueOnce(json({ accessToken: "tok" }))
      .mockResolvedValueOnce(json([{ id: "g1", title: "Empty" }]));
    await expect(
      lanCommanderClient.uploadForGame(CREDS, "Empty", {
        filePath: file,
        version: "1",
        changelog: "",
      })
    ).rejects.toThrow(/empty/);
    const urls = safeFetchMock.mock.calls.map((c) => c[0]);
    expect(urls).not.toContain("http://lc.lan:1337/api/Upload/Init");
    expect(urls).not.toContain("http://lc.lan:1337/api/Games/UploadArchive");
  });

  it("does not upload when LANCommander has no such game", async () => {
    safeFetchMock
      .mockResolvedValueOnce(json({ accessToken: "tok" }))
      .mockResolvedValueOnce(json([]));
    const outcome = await lanCommanderClient.uploadForGame(CREDS, "Quake", {
      filePath: "/x.zip",
      version: "1.0",
      changelog: "c",
    });
    expect(outcome.uploaded).toBe(false);
    expect(safeFetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("post-import upload", () => {
  const game = () => ({ title: "Quake", year: "1996", version: "v1.06", libraryPath: tmp });

  it("does nothing when disabled, without game details, or without a single zip", async () => {
    requestLanCommanderUploadAfterImport(undefined);
    requestLanCommanderUploadAfterImport(game());
    await vi.waitFor(() => expect(mockStorage.getSystemConfigs).toHaveBeenCalled());
    // The disabled path ends right after the settings read: let the pending work finish.
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(safeFetchMock).not.toHaveBeenCalled();

    await writeLanCommanderSettings({
      enabled: true,
      url: CREDS.url,
      password: "pw",
      username: "a",
    });
    await fs.writeFile(path.join(tmp, "game.rar"), "x");
    const warn = vi.spyOn(logger, "warn");
    requestLanCommanderUploadAfterImport(game());
    // The upload is skipped with a warning once the folder has been inspected.
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining("needs exactly one .zip")
      )
    );
    expect(safeFetchMock).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("uploads the zip with the version as LANCommander expects it", async () => {
    await writeLanCommanderSettings({
      enabled: true,
      url: CREDS.url,
      password: "pw",
      username: "a",
    });
    await fs.writeFile(path.join(tmp, "Quake.zip"), "zip");
    safeFetchMock
      .mockResolvedValueOnce(json({ accessToken: "tok" }))
      .mockResolvedValueOnce(json([{ id: "g1", title: "Quake" }]))
      .mockResolvedValueOnce(json({ key: "k1" }))
      .mockResolvedValue(new Response(null, { status: 200 }));
    requestLanCommanderUploadAfterImport(game());
    await vi.waitFor(() => expect(safeFetchMock).toHaveBeenCalledTimes(5));
    const attach = JSON.parse(safeFetchMock.mock.calls[4]?.[1].body as string);
    expect(attach.Version).toBe("1.06");
  });

  it("never throws when LANCommander is down", async () => {
    await writeLanCommanderSettings({
      enabled: true,
      url: CREDS.url,
      password: "pw",
      username: "a",
    });
    await fs.writeFile(path.join(tmp, "Quake.zip"), "zip");
    safeFetchMock.mockRejectedValue(new Error("down"));
    requestLanCommanderUploadAfterImport(game());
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
  app.use("/api/settings/lancommander", lanCommanderRouter);

  it("redacts the password and refuses to send it to another URL", async () => {
    await request(app)
      .post("/api/settings/lancommander")
      .send({ url: "http://lc.lan:1337", username: "a", password: "pw" })
      .expect(200);
    const res = await request(app).get("/api/settings/lancommander").expect(200);
    expect(res.body.password).toBe("********");
    await request(app)
      .post("/api/settings/lancommander")
      .send({ url: "http://evil.lan" })
      .expect(400);
    await request(app)
      .post("/api/settings/lancommander/test")
      .send({ url: "http://evil.lan" })
      .expect(400);
    await request(app).post("/api/settings/lancommander").send({ username: "other" }).expect(400);
    await request(app)
      .post("/api/settings/lancommander/test")
      .send({ username: "other" })
      .expect(400);
    await request(app).post("/api/settings/lancommander/test").send({ url: "" }).expect(400);
    await request(app).post("/api/settings/lancommander").send({ extra: 1 }).expect(400);
  });

  it("tests the saved connection", async () => {
    await writeLanCommanderSettings({ url: CREDS.url, username: "a", password: "pw" });
    safeFetchMock
      .mockResolvedValueOnce(json({ AccessToken: "tok" }))
      .mockResolvedValueOnce(json([{ Id: "1", Title: "Quake" }]));
    const res = await request(app).post("/api/settings/lancommander/test").send({}).expect(200);
    expect(res.body.games).toBe(1);
  });
});
