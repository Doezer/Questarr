/**
 * Spotify as a soundtrack source, with the user's own developer app: Authorization Code with PKCE,
 * so there is no client secret. The refresh token stays on the server (encrypted); the browser only
 * gets short-lived access tokens, which the Web Playback SDK needs to play.
 */
import crypto from "node:crypto";
import { storage } from "./storage.js";
import { safeFetch } from "./ssrf.js";
import { decryptCredential, encryptCredential } from "./credential-crypto.js";
import type { MusicAlbum } from "./music-server.js";

const ACCOUNTS = "https://accounts.spotify.com";
const API = "https://api.spotify.com/v1";
/** `streaming`, `user-read-email` and `user-read-private` are required by the Web Playback SDK. */
const SCOPES = "streaming user-read-email user-read-private user-modify-playback-state";
const LOGIN_TTL_MS = 10 * 60_000;
/** The most Spotify returns for a development-mode search. */
const SEARCH_LIMIT = 10;
export const SPOTIFY_ID_PATTERN = /^[A-Za-z0-9]{1,64}$/;
export const CALLBACK_PATH = "/spotify-callback";

export class SpotifyError extends Error {
  constructor(
    message: string,
    readonly status = 502
  ) {
    super(message);
  }
}

export interface SpotifyTrack {
  id: string;
  title: string;
  artist: string;
  disc: number;
  durationMs: number;
}

export interface SpotifyAlbum extends MusicAlbum {
  image: string | null;
}

interface Account {
  clientId: string;
  refreshToken: string;
}

const accountKey = (userId: string) => `music.spotify.${userId}`;
const albumKey = (gameId: string) => `music.spotify-album.${gameId}`;

/** Spotify accepts HTTPS, or plain HTTP on a loopback IP address. `localhost` is refused. */
export function isAllowedRedirectUri(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (!url.pathname.endsWith(CALLBACK_PATH) || url.search || url.hash) return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "[::1]");
}

async function readAccount(userId: string): Promise<Account | null> {
  const raw = await storage.getSystemConfig(accountKey(userId));
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw) as Partial<Account> | null;
    if (!saved?.clientId || !saved.refreshToken) return null;
    const refreshToken = await decryptCredential(saved.refreshToken);
    return refreshToken ? { clientId: saved.clientId, refreshToken } : null;
  } catch {
    return null;
  }
}

async function writeAccount(userId: string, account: Account): Promise<void> {
  await storage.setSystemConfig(
    accountKey(userId),
    JSON.stringify({
      clientId: account.clientId,
      refreshToken: await encryptCredential(account.refreshToken),
    })
  );
}

/** The client ID of the connected account, or null. */
export async function connectedClientId(userId: string): Promise<string | null> {
  return (await readAccount(userId))?.clientId ?? null;
}

interface Pending {
  userId: string;
  clientId: string;
  redirectUri: string;
  verifier: string;
  expires: number;
}

const pending = new Map<string, Pending>();
const tokens = new Map<string, { value: string; expires: number }>();
/** Spotify rotates PKCE refresh tokens, so two refreshes must never use the same one. */
const refreshing = new Map<string, Promise<string>>();
/** Bumped by a sign-in or a disconnect, so work started for the previous account is dropped. */
const generations = new Map<string, number>();
/** The latest sign-in or disconnect per user: an older sign-in that finishes late is dropped. */
const attempts = new Map<string, number>();
const writes = new Map<string, Promise<unknown>>();

const generation = (userId: string) => generations.get(userId) ?? 0;

function newAttempt(userId: string): number {
  const next = (attempts.get(userId) ?? 0) + 1;
  attempts.set(userId, next);
  return next;
}

/** Forgets what belongs to the user's current account, ahead of replacing it. */
function newGeneration(userId: string): number {
  const next = generation(userId) + 1;
  generations.set(userId, next);
  refreshing.delete(userId);
  tokens.delete(userId);
  return next;
}

/** Account writes for one user run one at a time, in the order they were asked for. */
function inTurn<T>(userId: string, task: () => Promise<T>): Promise<T> {
  const result = (writes.get(userId) ?? Promise.resolve()).then(task);
  writes.set(
    userId,
    result.catch(() => {})
  );
  return result;
}

/** Returns the Spotify page the user has to visit to allow their app. */
export function beginLogin(userId: string, clientId: string, redirectUri: string): string {
  const now = Date.now();
  for (const [state, login] of pending) {
    // One attempt per user, and no stale ones.
    if (login.expires < now || login.userId === userId) pending.delete(state);
  }
  const state = crypto.randomBytes(24).toString("base64url");
  const verifier = crypto.randomBytes(48).toString("base64url");
  pending.set(state, { userId, clientId, redirectUri, verifier, expires: now + LOGIN_TTL_MS });
  const query = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: redirectUri,
    scope: SCOPES,
    state,
    code_challenge_method: "S256",
    code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"),
  });
  return `${ACCOUNTS}/authorize?${query.toString()}`;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

async function requestToken(params: Record<string, string>): Promise<TokenResponse> {
  let response: Response;
  try {
    response = await safeFetch(`${ACCOUNTS}/api/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
      redirect: "error",
      requireHttps: true,
    });
  } catch {
    throw new SpotifyError("Could not reach Spotify");
  }
  if (response.status === 400 || response.status === 401) {
    throw new SpotifyError("Spotify refused the sign-in. Connect your account again.", 409);
  }
  if (!response.ok) throw new SpotifyError(`Spotify answered ${response.status}`);
  return (await response.json()) as TokenResponse;
}

function remember(userId: string, token: TokenResponse): string {
  if (!token.access_token) throw new SpotifyError("Spotify sent no access token");
  // A minute early, so a token never expires on its way to Spotify.
  const expires = Date.now() + ((token.expires_in ?? 3600) - 60) * 1000;
  tokens.set(userId, { value: token.access_token, expires });
  return token.access_token;
}

export async function completeLogin(userId: string, state: string, code: string): Promise<void> {
  const login = pending.get(state);
  // The state belongs to the user who started: a callback link sent to someone else does nothing.
  if (!login || login.userId !== userId || login.expires < Date.now()) {
    throw new SpotifyError("This sign-in has expired. Start again from Settings.", 400);
  }
  pending.delete(state);
  const attempt = newAttempt(userId);
  const token = await requestToken({
    grant_type: "authorization_code",
    client_id: login.clientId,
    code,
    redirect_uri: login.redirectUri,
    code_verifier: login.verifier,
  });
  if (!token.refresh_token) throw new SpotifyError("Spotify sent no refresh token");
  const refreshToken = token.refresh_token;
  // Disconnected, or signed in again, meanwhile: this answer is out of date.
  if (attempts.get(userId) !== attempt) throw new SpotifyError("Spotify is not connected", 409);
  const mine = newGeneration(userId);
  await inTurn(userId, () => writeAccount(userId, { clientId: login.clientId, refreshToken }));
  if (generation(userId) === mine) remember(userId, token);
}

export async function accessToken(userId: string): Promise<string> {
  const cached = tokens.get(userId);
  if (cached && cached.expires > Date.now()) return cached.value;
  let running = refreshing.get(userId);
  if (!running) {
    const mine = generation(userId);
    const assertCurrent = () => {
      // Disconnected or replaced while refreshing: do not bring the old account back.
      if (generation(userId) !== mine) throw new SpotifyError("Spotify is not connected", 409);
    };
    running = (async () => {
      // In turn, so a disconnect or sign-in still being saved is read, not what it replaces.
      const account = await inTurn(userId, () => readAccount(userId));
      assertCurrent();
      if (!account) throw new SpotifyError("Spotify is not connected", 409);
      const token = await requestToken({
        grant_type: "refresh_token",
        client_id: account.clientId,
        refresh_token: account.refreshToken,
      });
      await inTurn(userId, async () => {
        assertCurrent();
        if (!token.refresh_token) return;
        await writeAccount(userId, {
          clientId: account.clientId,
          refreshToken: token.refresh_token,
        });
      });
      assertCurrent();
      return remember(userId, token);
    })();
    refreshing.set(userId, running);
    const clear = () => {
      if (refreshing.get(userId) === running) refreshing.delete(userId);
    };
    running.then(clear, clear);
  }
  return running;
}

/** Forgets the account: tokens, client ID and any sign-in in progress. */
export async function disconnect(userId: string): Promise<void> {
  newAttempt(userId);
  newGeneration(userId);
  for (const [state, login] of pending) {
    if (login.userId === userId) pending.delete(state);
  }
  await inTurn(userId, () => storage.setSystemConfig(accountKey(userId), ""));
}

/** Identifies the current sign-in, for work that spans several calls. */
export function currentConnection(userId: string): number {
  return generation(userId);
}

/** `owner` pins the call to the account it started under: a later sign-in is not borrowed. */
async function apiGet(
  userId: string,
  path: string,
  owner = generation(userId),
  retried = false
): Promise<unknown> {
  const token = await accessToken(userId);
  if (generation(userId) !== owner) throw new SpotifyError("Spotify is not connected", 409);
  let response: Response;
  try {
    response = await safeFetch(`${API}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      requireHttps: true,
    });
  } catch {
    throw new SpotifyError("Could not reach Spotify");
  }
  if (response.status === 401) {
    // Revoked or expired early: one more try with a fresh token.
    // An account signed in since keeps its cached token, and gets no retry from this call.
    if (generation(userId) !== owner) throw new SpotifyError("Spotify is not connected", 409);
    tokens.delete(userId);
    if (!retried) return apiGet(userId, path, owner, true);
    throw new SpotifyError("Spotify refused the sign-in. Connect your account again.", 409);
  }
  if (response.status === 403) {
    throw new SpotifyError(
      "Spotify refused the request. The app owner needs Premium, and your account must be listed in the app's users."
    );
  }
  if (response.status === 404) throw new SpotifyError("Spotify no longer has this", 404);
  if (response.status === 429) throw new SpotifyError("Spotify is rate limiting. Try again later.");
  if (!response.ok) throw new SpotifyError(`Spotify answered ${response.status}`);
  return response.json();
}

interface ApiImage {
  url?: string;
}

interface ApiAlbum {
  id: string;
  name?: string;
  artists?: { name?: string }[];
  total_tracks?: number;
  images?: ApiImage[];
}

const artistNames = (artists: { name?: string }[] | undefined) =>
  (artists ?? [])
    .map((a) => a.name)
    .filter(Boolean)
    .join(", ");

export async function searchAlbums(
  userId: string,
  query: string,
  owner = generation(userId)
): Promise<SpotifyAlbum[]> {
  const params = new URLSearchParams({ q: query, type: "album", limit: String(SEARCH_LIMIT) });
  const body = (await apiGet(userId, `/search?${params.toString()}`, owner)) as {
    albums?: { items?: (ApiAlbum | null)[] };
  };
  return (body.albums?.items ?? [])
    .filter((a): a is ApiAlbum => !!a && SPOTIFY_ID_PATTERN.test(a.id))
    .map((a) => ({
      id: a.id,
      name: a.name ?? "",
      artist: artistNames(a.artists),
      trackCount: a.total_tracks ?? null,
      image: a.images?.[0]?.url ?? null,
    }));
}

interface ApiTrack {
  id?: string;
  name?: string;
  artists?: { name?: string }[];
  disc_number?: number;
  duration_ms?: number;
}

export async function albumTracks(
  userId: string,
  albumId: string,
  owner = generation(userId)
): Promise<SpotifyTrack[]> {
  const tracks: SpotifyTrack[] = [];
  // Four pages of 50 cover any soundtrack worth listing.
  for (let offset = 0; offset < 200; offset += 50) {
    const body = (await apiGet(
      userId,
      `/albums/${albumId}/tracks?limit=50&offset=${offset}`,
      owner
    )) as {
      items?: ApiTrack[];
      next?: string | null;
    };
    for (const t of body.items ?? []) {
      if (!t.id || !SPOTIFY_ID_PATTERN.test(t.id)) continue;
      tracks.push({
        id: t.id,
        title: t.name ?? "Untitled",
        artist: artistNames(t.artists),
        disc: t.disc_number ?? 1,
        durationMs: t.duration_ms ?? 0,
      });
    }
    if (!body.next) break;
  }
  return tracks;
}

export async function readChosenAlbum(gameId: string): Promise<SpotifyAlbum | null> {
  const raw = await storage.getSystemConfig(albumKey(gameId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SpotifyAlbum | null;
  } catch {
    return null;
  }
}

export async function writeChosenAlbum(gameId: string, album: SpotifyAlbum): Promise<void> {
  await storage.setSystemConfig(albumKey(gameId), JSON.stringify(album));
}
