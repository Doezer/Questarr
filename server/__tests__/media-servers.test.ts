import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

const { store, mockStorage, safeFetchMock, soundtrackMock, statMock } = vi.hoisted(() => {
  const store = new Map<string, string>();
  return {
    store,
    mockStorage: {
      getSystemConfig: vi.fn(async (key: string) => store.get(key)),
      setSystemConfig: vi.fn(async (key: string, value: string) => void store.set(key, value)),
    },
    safeFetchMock: vi.fn(),
    soundtrackMock: vi.fn(),
    statMock: vi.fn(),
  };
});

vi.mock("../storage.js", () => ({ storage: mockStorage }));
vi.mock("../ssrf.js", () => ({ safeFetch: safeFetchMock }));
vi.mock("../credential-crypto.js", () => ({
  encryptCredential: async (v: string) => `enc:${v}`,
  decryptCredential: async (v: string) => (v.startsWith("enc:") ? v.slice(4) : v),
}));
vi.mock("../soundtrack.js", () => ({
  scanSoundtrack: soundtrackMock,
  // The real rule: a loose collection above 60 tracks is game data, not an album.
  musicOnly: (tracks: unknown[]) => (tracks.length <= 60 ? tracks : []),
  AUDIO_MIME_TYPES: { ".flac": "audio/flac" },
  SOUNDTRACK_FOLDER_RE: /soundtrack/i,
}));
vi.mock("fs-extra", () => ({ default: { stat: statMock } }));
vi.mock("../middleware.js", () => ({
  sensitiveEndpointLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import {
  readMediaServerSettings,
  refreshMediaServer,
  requestMediaServerRefreshAfterImport,
  testMediaServer,
  writeMediaServerSettings,
  type MediaServerSettings,
} from "../media-servers.js";
import { mediaServersRouter } from "../routes/media-servers.js";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const plex: MediaServerSettings = {
  enabled: true,
  url: "http://plex:32400",
  secret: "tok",
  libraries: [],
};
const jellyfin: MediaServerSettings = { ...plex, url: "http://jf:8096" };

const plexSections = {
  MediaContainer: {
    Directory: [
      { key: "1", title: "Movies" },
      { key: "2", title: "Music" },
    ],
  },
};
const jellyfinFolders = [
  { ItemId: "aa", Name: "Movies" },
  { ItemId: "bb", Name: "Music" },
];

beforeEach(() => {
  store.clear();
  safeFetchMock.mockReset();
  soundtrackMock.mockReset();
});

describe("media server clients", () => {
  it("refreshes every Plex library when none are named", async () => {
    safeFetchMock
      .mockResolvedValueOnce(jsonResponse(plexSections))
      .mockResolvedValue(new Response(null, { status: 200 }));
    await refreshMediaServer("plex", plex);
    const urls = safeFetchMock.mock.calls.map((c) => c[0]);
    expect(urls).toEqual([
      "http://plex:32400/library/sections",
      "http://plex:32400/library/sections/1/refresh",
      "http://plex:32400/library/sections/2/refresh",
    ]);
    expect(safeFetchMock.mock.calls[1]?.[1]).toMatchObject({
      headers: expect.objectContaining({ "X-Plex-Token": "tok" }),
    });
  });

  it("refreshes only the named Plex libraries, ignoring case", async () => {
    safeFetchMock
      .mockResolvedValueOnce(jsonResponse(plexSections))
      .mockResolvedValue(new Response(null, { status: 200 }));
    await refreshMediaServer("plex", { ...plex, libraries: ["music"] });
    expect(safeFetchMock.mock.calls.map((c) => c[0])).toEqual([
      "http://plex:32400/library/sections",
      "http://plex:32400/library/sections/2/refresh",
    ]);
  });

  it("asks Jellyfin to refresh everything with one call when no library is named", async () => {
    safeFetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await refreshMediaServer("jellyfin", jellyfin);
    expect(safeFetchMock).toHaveBeenCalledTimes(1);
    expect(safeFetchMock.mock.calls[0]?.[0]).toBe("http://jf:8096/Library/Refresh");
    expect(safeFetchMock.mock.calls[0]?.[1]).toMatchObject({ method: "POST" });
  });

  it("refreshes a named Jellyfin library by its item id", async () => {
    safeFetchMock
      .mockResolvedValueOnce(jsonResponse(jellyfinFolders))
      .mockResolvedValue(new Response(null, { status: 204 }));
    await refreshMediaServer("jellyfin", { ...jellyfin, libraries: ["Music"] });
    expect(safeFetchMock.mock.calls[1]?.[0]).toBe("http://jf:8096/Items/bb/Refresh?Recursive=true");
  });

  it("test checks library names without starting a scan", async () => {
    safeFetchMock.mockImplementation(async () => jsonResponse(plexSections));
    await expect(testMediaServer("plex", { ...plex, libraries: ["Podcasts"] })).rejects.toThrow(
      /No library named "Podcasts"\. Available: Movies, Music/
    );
    await expect(testMediaServer("plex", plex)).resolves.toEqual(["Movies", "Music"]);
    expect(safeFetchMock.mock.calls.every((c) => !String(c[0]).includes("/refresh"))).toBe(true);
  });

  it("reports refused credentials without echoing the address", async () => {
    safeFetchMock.mockResolvedValue(new Response(null, { status: 401 }));
    await expect(testMediaServer("jellyfin", jellyfin)).rejects.toThrow(
      "Jellyfin refused the credentials"
    );
  });
});

describe("settings storage", () => {
  it("encrypts the credential at rest and reads it back", async () => {
    await writeMediaServerSettings("plex", { ...plex, url: "http://plex:32400///" });
    expect(store.get("mediaserver.plex")).toContain("enc:tok");
    expect(await readMediaServerSettings("plex")).toEqual(plex);
  });

  it("is off by default", async () => {
    expect((await readMediaServerSettings("jellyfin")).enabled).toBe(false);
  });
});

describe("refresh after an import", () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

  beforeEach(() => {
    statMock.mockResolvedValue({ isFile: () => false });
  });

  it("does nothing when no server is enabled", async () => {
    requestMediaServerRefreshAfterImport("/lib/Game");
    await flush();
    expect(soundtrackMock).not.toHaveBeenCalled();
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it("does not ask the server when the import holds no soundtrack", async () => {
    await writeMediaServerSettings("jellyfin", jellyfin);
    soundtrackMock.mockResolvedValue([]);
    requestMediaServerRefreshAfterImport("/lib/Game");
    await flush();
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it("asks every enabled server when a soundtrack arrived, and records the outcome", async () => {
    await writeMediaServerSettings("jellyfin", jellyfin);
    soundtrackMock.mockResolvedValue([{ id: "t" }]);
    safeFetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    requestMediaServerRefreshAfterImport("/lib/Game");
    await flush();
    expect(safeFetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(store.get("mediaserver.jellyfin.status") ?? "{}")).toMatchObject({
      ok: true,
    });
  });

  it("rescans for a single imported audio file, but not for another kind of file", async () => {
    await writeMediaServerSettings("jellyfin", jellyfin);
    safeFetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
    statMock.mockResolvedValue({ isFile: () => true });
    requestMediaServerRefreshAfterImport("/lib/Game/Album.flac");
    await flush();
    expect(safeFetchMock).toHaveBeenCalledTimes(1);
    safeFetchMock.mockClear();
    requestMediaServerRefreshAfterImport("/lib/Game/readme.txt");
    await flush();
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it("rescans for a big album placed straight in a soundtrack folder", async () => {
    await writeMediaServerSettings("jellyfin", jellyfin);
    safeFetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
    soundtrackMock.mockResolvedValue(Array.from({ length: 61 }, (_, i) => ({ id: `t${i}` })));
    requestMediaServerRefreshAfterImport("/lib/Game/Soundtrack");
    await flush();
    expect(safeFetchMock).toHaveBeenCalledTimes(1);
    safeFetchMock.mockClear();
    requestMediaServerRefreshAfterImport("/lib/Game");
    await flush();
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it("stops, without a status, when the server is disabled before the request is sent", async () => {
    await writeMediaServerSettings("jellyfin", jellyfin);
    soundtrackMock.mockResolvedValue([{ id: "t" }]);
    safeFetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
    // The settings are switched off while the soundtrack check is still running.
    statMock.mockImplementation(async () => {
      await writeMediaServerSettings("jellyfin", { ...jellyfin, enabled: false });
      return { isFile: () => false };
    });
    requestMediaServerRefreshAfterImport("/lib/Game");
    await flush();
    expect(safeFetchMock).not.toHaveBeenCalled();
    expect(store.get("mediaserver.jellyfin.status")).toBeUndefined();
  });

  it("swallows a server outage and shows it in the status", async () => {
    await writeMediaServerSettings("jellyfin", jellyfin);
    soundtrackMock.mockResolvedValue([{ id: "t" }]);
    safeFetchMock.mockResolvedValue(new Response(null, { status: 500 }));
    requestMediaServerRefreshAfterImport("/lib/Game");
    await flush();
    expect(JSON.parse(store.get("mediaserver.jellyfin.status") ?? "{}")).toMatchObject({
      ok: false,
      error: "Jellyfin answered 500",
    });
  });
});

describe("settings routes", () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { user: { id: string } }).user = { id: "u1" };
    next();
  });
  app.use("/api/settings/media-servers", mediaServersRouter);

  const body = {
    enabled: true,
    url: "http://plex:32400",
    secret: "tok",
    libraries: [" Music ", ""],
  };

  it("never returns the secret", async () => {
    await request(app).post("/api/settings/media-servers/plex").send(body).expect(200);
    const res = await request(app).get("/api/settings/media-servers/plex").expect(200);
    expect(res.body).toMatchObject({ secret: "********", libraries: ["Music"], enabled: true });
  });

  it("keeps the saved secret for the same address only", async () => {
    await request(app).post("/api/settings/media-servers/plex").send(body).expect(200);
    await request(app)
      .post("/api/settings/media-servers/plex")
      .send({ ...body, secret: "********", libraries: [] })
      .expect(200);
    expect((await readMediaServerSettings("plex")).secret).toBe("tok");
    await request(app)
      .post("/api/settings/media-servers/plex")
      .send({ ...body, secret: "********", url: "http://evil:1" })
      .expect(400);
  });

  it("hides a rescan result that belongs to another address", async () => {
    await request(app).post("/api/settings/media-servers/plex").send(body).expect(200);
    store.set(
      "mediaserver.plex.status",
      JSON.stringify({
        url: "http://plex:32400",
        at: "2026-12-26T10:00:00Z",
        ok: false,
        error: "x",
      })
    );
    const same = await request(app).get("/api/settings/media-servers/plex").expect(200);
    expect(same.body.status).toMatchObject({ ok: false, error: "x" });
    await request(app)
      .post("/api/settings/media-servers/plex")
      .send({ ...body, url: "http://other:32400" })
      .expect(200);
    const moved = await request(app).get("/api/settings/media-servers/plex").expect(200);
    expect(moved.body.status.at).toBeNull();
  });

  it("does not let an overlapping save put back an older credential", async () => {
    await request(app).post("/api/settings/media-servers/plex").send(body).expect(200);
    // A masked save and a save with a new token, sent together.
    await Promise.all([
      request(app)
        .post("/api/settings/media-servers/plex")
        .send({ ...body, secret: "********", libraries: ["A"] }),
      request(app)
        .post("/api/settings/media-servers/plex")
        .send({ ...body, secret: "newer" }),
    ]);
    expect((await readMediaServerSettings("plex")).secret).toBe("newer");
  });

  it("keeps a library name with a comma whole", async () => {
    await request(app)
      .post("/api/settings/media-servers/plex")
      .send({ ...body, libraries: ["Music, Concerts"] })
      .expect(200);
    expect((await readMediaServerSettings("plex")).libraries).toEqual(["Music, Concerts"]);
  });

  it("rejects an unknown server and a bad address", async () => {
    await request(app).get("/api/settings/media-servers/emby").expect(404);
    await request(app)
      .post("/api/settings/media-servers/plex")
      .send({ ...body, url: "ftp://x" })
      .expect(400);
  });

  it("tests what is typed without saving it", async () => {
    safeFetchMock.mockImplementation(async () => jsonResponse(plexSections));
    const res = await request(app)
      .post("/api/settings/media-servers/plex/test")
      .send(body)
      .expect(200);
    expect(res.body.libraries).toEqual(["Movies", "Music"]);
    expect(store.has("mediaserver.plex")).toBe(false);
  });
});
