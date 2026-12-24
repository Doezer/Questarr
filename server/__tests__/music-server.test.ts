import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import http from "node:http";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { createLoggerMocks } from "./fixtures/common-route-mocks.js";
import { storage } from "../storage.js";
import { musicServerRoutes } from "../music-server-routes.js";
import { matchAlbum } from "../music-server.js";

vi.mock("../storage.js", () => ({
  storage: {
    getGame: vi.fn(),
    getSystemConfig: vi.fn(),
    setSystemConfig: vi.fn(),
    setSystemConfigBatch: vi.fn(),
  },
}));
vi.mock("../logger.js", () => createLoggerMocks());
vi.mock("../credential-crypto.js", () => ({
  encryptCredential: async (v: string) => (v ? `enc:${v}` : v),
  decryptCredential: async (v: string) => v.replace(/^enc:/, ""),
}));
vi.mock("../auth.js", () => ({
  authenticateToken: (req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = { id: "user-1" };
    next();
  },
}));

const gameId = "123e4567-e89b-12d3-a456-426614174000";
const config = new Map<string, string>();
const seen: { url: string; headers: http.IncomingHttpHeaders }[] = [];
let upstream: http.Server;
let base: string;
let emptyMatch = false;

/** A small stand-in for both server types. */
function handle(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url ?? "/", "http://x");
  seen.push({ url: req.url ?? "", headers: req.headers });
  const json = (body: unknown) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  };
  const audio = () => {
    if (req.headers.range === "bytes=0-1") {
      res.writeHead(206, { "content-type": "audio/mpeg", "content-range": "bytes 0-1/5" });
      return res.end("au");
    }
    res.writeHead(200, { "content-type": "audio/mpeg" });
    res.end("audio");
  };
  if (url.pathname.startsWith("/rest/")) {
    const sub = (body: object) => json({ "subsonic-response": { status: "ok", ...body } });
    const expected = crypto
      .createHash("md5")
      .update("pw" + url.searchParams.get("s"))
      .digest("hex");
    if (url.searchParams.get("t") !== expected) {
      return json({
        "subsonic-response": {
          status: "failed",
          error: { code: 40, message: `Wrong for ${req.url}` },
        },
      });
    }
    if (url.pathname === "/rest/ping.view") return sub({});
    if (url.pathname === "/rest/search3.view") {
      return sub({
        searchResult3: {
          album: [
            { id: "al-2", name: "Hades II (Original Soundtrack)", artist: "D" },
            { id: "al-1", name: "Hades: Original Soundtrack", artist: "D", songCount: 1 },
          ],
        },
      });
    }
    if (url.pathname === "/rest/getAlbum.view") {
      if (url.searchParams.get("id") === "al-1" && emptyMatch) return sub({ album: {} });
      if (url.searchParams.get("id") === "gone") {
        return json({
          "subsonic-response": { status: "failed", error: { code: 70, message: "gone" } },
        });
      }
      return sub({ album: { song: [{ id: "tr-1", title: "No Escape", suffix: "mp3" }] } });
    }
    if (url.searchParams.get("id") === "missing") return sub({});
    if (url.searchParams.get("id") === "past-end") {
      res.writeHead(416, { "content-range": "bytes */5", "content-length": "9" });
      return res.end("too far..");
    }
    return audio();
  }
  if (req.headers.authorization !== 'MediaBrowser Token="key"') {
    res.writeHead(401);
    return res.end();
  }
  if (url.pathname === "/System/Info") return json({ Version: "12" });
  if (url.pathname === "/Items") {
    return url.searchParams.get("ParentId")
      ? json({
          Items: [{ Id: "t1", Name: "Song", Container: "mov,mp4,m4a,3gp", ParentIndexNumber: 2 }],
        })
      : json({ Items: [{ Id: "a1", Name: "Hades OST", AlbumArtist: "D" }] });
  }
  return audio();
}

const app = express();
app.use(express.json());
app.use(musicServerRoutes);

/** The id the track list and album search name the current server by. */
const currentServer = async () =>
  (await request(app).get(`/api/games/${gameId}/music/albums`)).body.server as string;
const stream = async (trackId: string) =>
  request(app).get(
    `/api/games/${gameId}/music/tracks/${trackId}/stream?server=${await currentServer()}`
  );
const choose = async (album: object) =>
  request(app)
    .put(`/api/games/${gameId}/music/album`)
    .send({ album, server: await currentServer() });

const save = (body: Record<string, string>) =>
  request(app)
    .post("/api/settings/music-server")
    .send({ provider: "subsonic", url: base, username: "u", secret: "pw", ...body });

beforeAll(async () => {
  upstream = http.createServer(handle);
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
});
afterAll(() => {
  upstream.close();
});
beforeEach(() => {
  emptyMatch = false;
  config.clear();
  seen.length = 0;
  vi.mocked(storage.getSystemConfig).mockImplementation(async (k) => config.get(k));
  vi.mocked(storage.setSystemConfig).mockImplementation(async (k, v) => {
    config.set(k, v);
  });
  vi.mocked(storage.setSystemConfigBatch).mockImplementation(async (entries) => {
    for (const e of entries) config.set(e.key, e.value);
  });
  vi.mocked(storage.getGame).mockResolvedValue({
    id: gameId,
    userId: "user-1",
    title: "Hades",
  } as never);
});

describe("matchAlbum", () => {
  const album = (name: string) => ({ id: name, name, artist: "", trackCount: null });

  it("accepts the title with soundtrack wording only", () => {
    for (const name of ["Hades", "HADES OST", "Hades - Original Game Soundtrack"]) {
      expect(matchAlbum("Hades", [album(name)])?.name).toBe(name);
    }
    expect(matchAlbum("Hades", [album("Hades II Soundtrack"), album("Hades Remixed")])).toBeNull();
    expect(matchAlbum("", [album("Soundtrack")])).toBeNull();
  });
});

describe("music server routes", () => {
  it("stores the secret encrypted and never returns it", async () => {
    await save({}).expect(200);
    expect(JSON.parse(config.get("music.server")!).secret).toBe("enc:pw");
    const res = await request(app).get("/api/settings/music-server").expect(200);
    expect(res.body.secret).toBe("********");
  });

  it("does not send a saved secret to another address", async () => {
    await save({});
    await save({ url: "http://other.example", secret: "********" }).expect(400);
    await request(app)
      .post("/api/settings/music-server/test")
      .send({ provider: "jellyfin", url: base, username: "", secret: "********" })
      .expect(400);
  });

  it("tests the connection and reports bad credentials", async () => {
    const test = (secret: string, provider = "subsonic") =>
      request(app)
        .post("/api/settings/music-server/test")
        .send({ provider, url: base, username: "u", secret });
    await test("pw").expect(200);
    expect((await test("nope").expect(502)).body.error).toBe(
      "The music server refused the credentials"
    );
    await test("key", "jellyfin").expect(200);
    await test("bad", "jellyfin").expect(502);
    await test("").expect(400);
  });

  it("says when nothing is configured", async () => {
    const res = await request(app).get(`/api/games/${gameId}/music`).expect(200);
    expect(res.body).toEqual({ configured: false, album: null, tracks: [] });
  });

  it("finds the matching Subsonic album and streams a range of a track", async () => {
    await save({});
    const res = await request(app).get(`/api/games/${gameId}/music`).expect(200);
    expect(res.body.album.id).toBe("al-1");
    expect(res.body.tracks).toEqual([
      { id: "tr-1", title: "No Escape", folder: "", format: "mp3", size: 0 },
    ]);
    const part = await request(app)
      .get(`/api/games/${gameId}/music/tracks/tr-1/stream?server=${res.body.server}`)
      .set("Range", "bytes=0-1")
      .expect(206);
    expect(part.headers["content-range"]).toBe("bytes 0-1/5");
    expect(seen.at(-1)?.url).toContain("format=raw");
    // The password itself never goes over the wire.
    expect(seen.every((s) => !s.url.includes("pw&") && !s.url.includes("p=pw"))).toBe(true);
    expect((await stream("missing")).status).toBe(404);
  });

  it("works with Jellyfin, authenticating by header only", async () => {
    await save({ provider: "jellyfin", username: "", secret: "key" });
    const res = await request(app).get(`/api/games/${gameId}/music`).expect(200);
    expect(res.body.tracks[0]).toMatchObject({ id: "t1", folder: "Disc 2", format: "m4a" });
    expect((await stream("t1")).status).toBe(200);
    expect(seen.at(-1)?.url).toBe("/Audio/t1/stream?static=true");
  });

  it("remembers the chosen album for this server only", async () => {
    await save({});
    const album = { id: "al-2", name: "Picked", artist: "D", trackCount: null };
    expect((await choose(album)).status).toBe(200);
    const res = await request(app).get(`/api/games/${gameId}/music`);
    expect(res.body.album.name).toBe("Picked");
    await save({ provider: "jellyfin", secret: "key" });
    const other = await request(app).get(`/api/games/${gameId}/music`);
    expect(other.body.album.id).toBe("a1");
  });

  it("matches again when the remembered album is gone", async () => {
    await save({});
    const album = { id: "gone", name: "Old", artist: "D", trackCount: null };
    expect((await choose(album)).status).toBe(200);
    const res = await request(app).get(`/api/games/${gameId}/music`).expect(200);
    expect(res.body.album.id).toBe("al-1");
  });

  it("says the lookup failed when the remembered album is gone and nothing else matches", async () => {
    await save({});
    const album = { id: "gone", name: "Old", artist: "D", trackCount: null };
    expect((await choose(album)).status).toBe(200);
    vi.mocked(storage.getGame).mockResolvedValue({
      id: gameId,
      userId: "user-1",
      title: "Celeste",
    } as never);
    const res = await request(app).get(`/api/games/${gameId}/music`).expect(200);
    expect(res.body).toMatchObject({ configured: true, album: null, lookupFailed: true });
  });

  it("still says the lookup failed when the replacement album has no tracks", async () => {
    await save({});
    const album = { id: "gone", name: "Old", artist: "D", trackCount: null };
    expect((await choose(album)).status).toBe(200);
    emptyMatch = true;
    const res = await request(app).get(`/api/games/${gameId}/music`).expect(200);
    expect(res.body).toMatchObject({ tracks: [], lookupFailed: true });
  });

  it("clears the secret when the field is emptied", async () => {
    await save({});
    await save({ secret: "" }).expect(200);
    expect(JSON.parse(config.get("music.server")!).secret).toBe("");
  });

  it("searches albums", async () => {
    await save({});
    const res = await request(app).get(`/api/games/${gameId}/music/albums?q=hades`).expect(200);
    expect(res.body.albums).toHaveLength(2);
    expect(seen.at(-1)?.url).toContain("query=hades");
  });

  it("refuses track and album ids from a server that was since replaced", async () => {
    await save({});
    const old = await currentServer();
    await save({ provider: "jellyfin", secret: "key" });
    await request(app).get(`/api/games/${gameId}/music/tracks/t1/stream?server=${old}`).expect(409);
    const album = { id: "al-1", name: "Old", artist: "D", trackCount: null };
    await request(app)
      .put(`/api/games/${gameId}/music/album`)
      .send({ album, server: old })
      .expect(409);
  });

  it("drops the length of a 416 body it does not relay", async () => {
    await save({});
    const res = await request(app)
      .get(`/api/games/${gameId}/music/tracks/past-end/stream?server=${await currentServer()}`)
      .set("Range", "bytes=99-")
      .expect(416);
    expect(res.headers["content-range"]).toBe("bytes */5");
    expect(res.headers["content-length"]).not.toBe("9");
  });

  it("hides other users' games", async () => {
    vi.mocked(storage.getGame).mockResolvedValue({ id: gameId, userId: "someone" } as never);
    await request(app).get(`/api/games/${gameId}/music`).expect(404);
    await request(app).get(`/api/games/${gameId}/music/tracks/t1/stream`).expect(404);
  });

  it("reports an unreachable server without leaking the request URL", async () => {
    await save({ url: "http://127.0.0.1:1" });
    const res = await request(app).get(`/api/games/${gameId}/music`).expect(502);
    expect(res.body.error).toMatch(/^Could not reach the music server/);
    expect(res.body.error).not.toContain("t=");
  });
});
