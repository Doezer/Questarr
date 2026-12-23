import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import crypto from "node:crypto";
import { createLoggerMocks } from "./fixtures/common-route-mocks.js";
import { storage } from "../storage.js";
import { safeFetch } from "../ssrf.js";
import { spotifyRoutes } from "../spotify-routes.js";
import { isAllowedRedirectUri } from "../spotify.js";

vi.mock("../storage.js", () => ({
  storage: { getGame: vi.fn(), getSystemConfig: vi.fn(), setSystemConfig: vi.fn() },
}));
vi.mock("../ssrf.js", () => ({ safeFetch: vi.fn() }));
vi.mock("../logger.js", () => createLoggerMocks());
vi.mock("../credential-crypto.js", () => ({
  encryptCredential: async (v: string) => `enc:${v}`,
  decryptCredential: async (v: string) => v.replace(/^enc:/, ""),
}));
let currentUser = "user-1";
vi.mock("../auth.js", () => ({
  authenticateToken: (req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = { id: currentUser };
    next();
  },
}));
vi.mock("../middleware.js", () => ({
  sanitizeGameId: (_q: unknown, _s: unknown, next: () => void) => next(),
  sensitiveEndpointLimiter: (_q: unknown, _s: unknown, next: () => void) => next(),
  validateRequest: (_q: unknown, _s: unknown, next: () => void) => next(),
}));

const gameId = "123e4567-e89b-12d3-a456-426614174000";
const clientId = "a".repeat(32);
const redirectUri = "https://q.example/spotify-callback";
const config = new Map<string, string>();
let apiStatus = 200;

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function fakeSpotify(url: string, init?: { body?: unknown }): Response {
  if (url.endsWith("/api/token")) {
    const params = new URLSearchParams(String(init?.body));
    if (params.get("grant_type") === "refresh_token") {
      return reply({ access_token: "access-2", refresh_token: "refresh-2", expires_in: 3600 });
    }
    // Expires at once, so the next call has to refresh.
    return reply({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 0 });
  }
  if (apiStatus !== 200) return reply({}, apiStatus);
  if (url.includes("/search?")) {
    return reply({
      albums: {
        items: [
          null,
          { id: "seq", name: "Hades II (Original Soundtrack)" },
          {
            id: "al1",
            name: "Hades: Original Soundtrack",
            artists: [{ name: "Darren Korb" }],
            total_tracks: 1,
            images: [{ url: "https://i.scdn.co/image/x" }],
          },
        ],
      },
    });
  }
  return reply({ items: [{ id: "tr1", name: "No Escape", duration_ms: 1000 }], next: null });
}

const app = express();
app.use(express.json());
app.use(spotifyRoutes);

async function connect() {
  const login = await request(app).post("/api/spotify/login").send({ clientId, redirectUri });
  const url = new URL(login.body.url);
  await request(app)
    .post("/api/spotify/callback")
    .send({ state: url.searchParams.get("state"), code: "code" })
    .expect(200);
  return url;
}

beforeEach(async () => {
  currentUser = "user-1";
  apiStatus = 200;
  await request(app).delete("/api/spotify");
  config.clear();
  vi.mocked(safeFetch).mockReset();
  vi.mocked(safeFetch).mockImplementation(async (url, init) => fakeSpotify(url, init));
  vi.mocked(storage.getSystemConfig).mockImplementation(async (k) => config.get(k));
  vi.mocked(storage.setSystemConfig).mockImplementation(async (k, v) => {
    config.set(k, v);
  });
  vi.mocked(storage.getGame).mockResolvedValue({
    id: gameId,
    userId: "user-1",
    title: "Hades",
  } as never);
});

describe("redirect address", () => {
  it("accepts HTTPS and loopback IPs only", () => {
    expect(isAllowedRedirectUri(redirectUri)).toBe(true);
    expect(isAllowedRedirectUri("http://127.0.0.1:5000/spotify-callback")).toBe(true);
    expect(isAllowedRedirectUri("http://localhost:5000/spotify-callback")).toBe(false);
    expect(isAllowedRedirectUri("http://192.168.1.2/spotify-callback")).toBe(false);
    expect(isAllowedRedirectUri("https://q.example/elsewhere")).toBe(false);
    expect(isAllowedRedirectUri("nonsense")).toBe(false);
  });
});

describe("spotify routes", () => {
  it("signs in with PKCE and keeps the refresh token encrypted", async () => {
    const url = await connect();
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    const sent = new URLSearchParams(String(vi.mocked(safeFetch).mock.calls[0]![1]!.body));
    const challenge = crypto
      .createHash("sha256")
      .update(sent.get("code_verifier")!)
      .digest("base64url");
    expect(url.searchParams.get("code_challenge")).toBe(challenge);
    expect(JSON.parse(config.get("music.spotify.user-1")!).refreshToken).toBe("enc:refresh-1");
    const status = await request(app).get("/api/spotify").expect(200);
    expect(status.body).toEqual({ connected: true, clientId });
  });

  it("refuses a callback from another user, or used twice", async () => {
    const login = await request(app).post("/api/spotify/login").send({ clientId, redirectUri });
    const state = new URL(login.body.url).searchParams.get("state");
    currentUser = "user-2";
    await request(app).post("/api/spotify/callback").send({ state, code: "c" }).expect(400);
    currentUser = "user-1";
    await request(app).post("/api/spotify/callback").send({ state, code: "c" }).expect(200);
    await request(app).post("/api/spotify/callback").send({ state, code: "c" }).expect(400);
  });

  it("refreshes once for parallel requests and stores the rotated token", async () => {
    await connect();
    const [a, b] = await Promise.all([
      request(app).get("/api/spotify/token"),
      request(app).get("/api/spotify/token"),
    ]);
    expect([a.body.accessToken, b.body.accessToken]).toEqual(["access-2", "access-2"]);
    expect(vi.mocked(safeFetch)).toHaveBeenCalledTimes(2);
    expect(JSON.parse(config.get("music.spotify.user-1")!).refreshToken).toBe("enc:refresh-2");
  });

  it("finds the game's album and remembers another choice", async () => {
    await request(app)
      .get(`/api/games/${gameId}/spotify`)
      .expect(200, { connected: false, album: null, tracks: [] });
    await connect();
    const found = await request(app).get(`/api/games/${gameId}/spotify`).expect(200);
    expect(found.body.album.id).toBe("al1");
    expect(found.body.tracks).toEqual([
      { id: "tr1", title: "No Escape", artist: "", disc: 1, durationMs: 1000 },
    ]);
    const search = await request(app).get(`/api/games/${gameId}/spotify/albums`).expect(200);
    const picked = search.body.albums[0];
    await request(app)
      .put(`/api/games/${gameId}/spotify/album`)
      .send({ album: picked })
      .expect(200);
    const again = await request(app).get(`/api/games/${gameId}/spotify`).expect(200);
    expect(again.body.album.id).toBe("seq");
    await request(app)
      .put(`/api/games/${gameId}/spotify/album`)
      .send({ album: { ...picked, image: "https://elsewhere.example/x" } })
      .expect(400);
  });

  it("explains a refusal and forgets the account on disconnect", async () => {
    await connect();
    apiStatus = 403;
    const refused = await request(app).get(`/api/games/${gameId}/spotify`).expect(502);
    expect(refused.body.error).toMatch(/Premium/);
    await request(app).delete("/api/spotify").expect(200);
    expect(config.get("music.spotify.user-1")).toBe("");
    await request(app).get("/api/spotify/token").expect(409);
  });

  it("stays disconnected when the account is removed during a refresh", async () => {
    await connect();
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    vi.mocked(safeFetch).mockImplementation(async (url, init) => {
      await gate;
      return fakeSpotify(String(url), init as { body?: unknown });
    });
    const refresh = request(app)
      .get("/api/spotify/token")
      .then((res) => res);
    await vi.waitFor(() => expect(safeFetch).toHaveBeenCalledTimes(2));
    await request(app).delete("/api/spotify").expect(200);
    release();
    expect((await refresh).status).toBe(409);
    expect(config.get("music.spotify.user-1")).toBe("");
    await request(app).get("/api/spotify/token").expect(409);
  });

  it("does not refresh an account whose removal is still being saved", async () => {
    await connect();
    vi.mocked(safeFetch).mockClear();
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    vi.mocked(storage.setSystemConfig).mockImplementationOnce(async (key, value) => {
      await gate;
      config.set(key, value);
    });
    const removal = request(app)
      .delete("/api/spotify")
      .then((res) => res);
    await vi.waitFor(() =>
      expect(storage.setSystemConfig).toHaveBeenLastCalledWith("music.spotify.user-1", "")
    );
    const refresh = request(app)
      .get("/api/spotify/token")
      .then((res) => res);
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    expect((await removal).status).toBe(200);
    expect((await refresh).status).toBe(409);
    expect(safeFetch).not.toHaveBeenCalled();
    expect(config.get("music.spotify.user-1")).toBe("");
  });

  it("retries once with a fresh token when Spotify answers 401", async () => {
    await connect();
    await request(app).get("/api/spotify/token").expect(200);
    let calls = 0;
    vi.mocked(safeFetch).mockImplementation(async (url, init) => {
      if (String(url).includes("/search?") && ++calls === 1) return reply({}, 401);
      return fakeSpotify(String(url), init as { body?: unknown });
    });
    await request(app).get(`/api/games/${gameId}/spotify/albums`).expect(200);
    expect(calls).toBe(2);
    apiStatus = 401;
    await request(app).get(`/api/games/${gameId}/spotify/albums`).expect(409);
  });

  it("hides other users' games", async () => {
    vi.mocked(storage.getGame).mockResolvedValue({ id: gameId, userId: "someone" } as never);
    await request(app).get(`/api/games/${gameId}/spotify`).expect(404);
  });
});
