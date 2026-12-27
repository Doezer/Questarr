import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  DELUGE_HASH,
  delugeError,
  delugeOk,
  delugeTorrentStatus,
} from "../fixtures/downloader-responses/index.js";
import { bodyJson, createDownloader, jsonResponse } from "./helpers.js";

const safeFetchMock = vi.fn();

vi.mock("../../logger.js", () => ({
  downloadersLogger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
vi.mock("../../ssrf.js", () => ({
  isSafeUrl: vi.fn().mockResolvedValue(true),
  safeFetch: (...args: unknown[]) => safeFetchMock(...args),
}));

const { DelugeClient } = await import("../../downloaders/deluge.js");

const SESSION_COOKIE =
  "_session_id=0a1b2c3d4e5f60718293a4b5c6d7e8f901234567; Expires=Sun, 27 Dec 2026 10:00:00 GMT; Path=/; HttpOnly; Max-Age=3600";

type Rpc = (params: unknown[]) => unknown;

/** Answers the Web UI's `/json` endpoint from a table of method name to result or handler. */
function serve(methods: Record<string, Rpc | unknown>) {
  safeFetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    const { method, params, id } = bodyJson(init) as {
      method: string;
      params: unknown[];
      id: number;
    };
    const entry = methods[method];
    if (entry === undefined) {
      return jsonResponse(delugeError(`Unknown method ${method}`, 2, id));
    }
    const result = typeof entry === "function" ? (entry as Rpc)(params) : entry;
    const headers: Record<string, string> =
      method === "auth.login" ? { "Set-Cookie": SESSION_COOKIE } : {};
    if (result instanceof Error) return jsonResponse(delugeError(result.message, 1, id));
    return jsonResponse(delugeOk(result, id), { headers });
  });
}

const connected = {
  "auth.login": true,
  "web.connected": true,
  "daemon.get_version": "2.1.1",
};

const client = (overrides = {}) =>
  new DelugeClient(
    createDownloader({
      type: "deluge",
      url: "http://deluge.lan:8112",
      password: "deluge",
      downloadPath: "/downloads/games",
      ...overrides,
    })
  );

beforeEach(() => {
  safeFetchMock.mockReset();
});

describe("Deluge contract (recorded responses)", () => {
  it("logs in, checks the daemon link and reports the version", async () => {
    serve(connected);
    await expect(client().testConnection()).resolves.toEqual({
      success: true,
      message: "Connected successfully to Deluge 2.1.1",
    });
  });

  it("replays the _session_id cookie on later calls", async () => {
    serve(connected);
    await client().testConnection();
    const second = safeFetchMock.mock.calls[1]![1] as RequestInit;
    expect((second.headers as Record<string, string>).Cookie).toBe(
      "_session_id=0a1b2c3d4e5f60718293a4b5c6d7e8f901234567"
    );
  });

  it("rejects a wrong password (auth.login answers false)", async () => {
    serve({ ...connected, "auth.login": false });
    const result = await client().testConnection();
    expect(result.success).toBe(false);
    expect(result.message).toContain("Invalid password");
  });

  it("connects the Web UI to the first daemon host when none is connected", async () => {
    let linked = false;
    serve({
      ...connected,
      "web.connected": () => linked,
      // Deluge 2 lists hosts as [id, host, port, status].
      "web.get_hosts": [["c2f5a1b0d3e4", "127.0.0.1", 58846, "Online"]],
      "web.connect": () => {
        linked = true;
        return null;
      },
    });
    const result = await client().testConnection();
    expect(result.success).toBe(true);
    const methods = safeFetchMock.mock.calls.map((c) => bodyJson(c[1] as RequestInit).method);
    expect(methods).toContain("web.connect");
  });

  it("fails clearly when the Web UI has no daemon configured", async () => {
    serve({ ...connected, "web.connected": false, "web.get_hosts": [] });
    const result = await client().testConnection();
    expect(result.success).toBe(false);
    expect(result.message).toContain("No Deluge daemon hosts");
  });

  it("surfaces a JSON-RPC error object as a failed call", async () => {
    serve({ ...connected, "daemon.get_version": new Error("Not authenticated") });
    const result = await client().testConnection();
    expect(result.success).toBe(false);
    expect(result.message).toContain("Not authenticated");
  });

  it("maps a downloading torrent from core.get_torrent_status", async () => {
    serve({ ...connected, "core.get_torrent_status": delugeTorrentStatus() });
    const status = await client().getDownloadStatus(DELUGE_HASH);
    expect(status).toMatchObject({
      id: DELUGE_HASH,
      name: "Some.Game-GRP",
      status: "downloading",
      // Deluge reports progress as a 0-100 float.
      progress: 43,
      downloadSpeed: 2097152,
      uploadSpeed: 65536,
      eta: 1800,
      size: 4294967296,
      seeders: 12,
      leechers: 4,
      category: "games",
    });
    // The tracker status "OK" must not turn into an error message.
    expect(status?.error).toBeUndefined();
  });

  it("treats the empty object Deluge returns for an unknown hash as not found", async () => {
    serve({ ...connected, "core.get_torrent_status": {} });
    await expect(client().getDownloadStatus(DELUGE_HASH)).resolves.toBeNull();
  });

  it.each([
    [{ state: "Seeding", progress: 100, eta: 0 }, "seeding"],
    [{ state: "Paused", progress: 17 }, "paused"],
    [{ state: "Paused", progress: 100 }, "completed"],
    [{ state: "Queued", progress: 0 }, "paused"],
    [{ state: "Checking", progress: 12 }, "downloading"],
    [{ state: "Moving", progress: 100 }, "unpacking"],
    [{ state: "Moving", progress: 40 }, "unpacking"],
    [{ state: "Error", progress: 5, message: "Error: No space left on device" }, "error"],
  ])("maps %j to %s", async (overrides, expected) => {
    serve({ ...connected, "core.get_torrent_status": delugeTorrentStatus(overrides) });
    const status = await client().getDownloadStatus(DELUGE_HASH);
    expect(status?.status).toBe(expected);
  });

  it("keeps the daemon's error message only for torrents in the Error state", async () => {
    serve({
      ...connected,
      "core.get_torrent_status": delugeTorrentStatus({
        state: "Error",
        message: "Error: No space left on device",
      }),
    });
    const status = await client().getDownloadStatus(DELUGE_HASH);
    expect(status?.error).toBe("Error: No space left on device");
  });

  it("drops the 'no ETA' values Deluge uses (0, and absurdly large numbers)", async () => {
    serve({ ...connected, "core.get_torrent_status": delugeTorrentStatus({ eta: 0 }) });
    const first = await client().getDownloadStatus(DELUGE_HASH);
    expect(first?.id).toBe(DELUGE_HASH);
    expect(first?.eta).toBeUndefined();
    serve({
      ...connected,
      "core.get_torrent_status": delugeTorrentStatus({ eta: 31536000 * 5 }),
    });
    const status = await client().getDownloadStatus(DELUGE_HASH);
    expect(status?.id).toBe(DELUGE_HASH);
    expect(status?.eta).toBeUndefined();
  });

  it("lists every torrent keyed by hash", async () => {
    const other = "fedcba9876543210fedcba9876543210fedcba98";
    serve({
      ...connected,
      "core.get_torrents_status": {
        [DELUGE_HASH]: delugeTorrentStatus(),
        [other]: delugeTorrentStatus({ name: "Other", state: "Seeding", progress: 100 }),
      },
    });
    const all = await client().getAllDownloads();
    expect(all.map((d) => [d.id, d.status])).toEqual([
      [DELUGE_HASH, "downloading"],
      [other, "seeding"],
    ]);
  });

  it("returns an empty list for an empty client", async () => {
    serve({ ...connected, "core.get_torrents_status": {} });
    await expect(client().getAllDownloads()).resolves.toEqual([]);
  });

  it("adds a magnet and uses the info hash Deluge returns", async () => {
    serve({
      ...connected,
      "core.add_torrent_magnet": DELUGE_HASH.toUpperCase(),
      "label.add": null,
      "label.set_torrent": null,
    });
    const result = await client().addDownload({
      url: `magnet:?xt=urn:btih:${DELUGE_HASH}&dn=Some.Game`,
      title: "Some.Game",
      category: "games",
    });
    expect(result).toMatchObject({ success: true, id: DELUGE_HASH });
    const add = safeFetchMock.mock.calls
      .map((c) => bodyJson(c[1] as RequestInit))
      .find((b) => b.method === "core.add_torrent_magnet")!;
    expect((add.params as unknown[])[1]).toEqual({ download_location: "/downloads/games" });
  });

  it("recognises a duplicate magnet (Deluge answers null) when the torrent exists", async () => {
    serve({
      ...connected,
      "core.add_torrent_magnet": null,
      "core.get_torrent_status": { name: "Some.Game" },
    });
    const result = await client().addDownload({
      url: `magnet:?xt=urn:btih:${DELUGE_HASH}&dn=Some.Game`,
      title: "Some.Game",
    });
    expect(result).toMatchObject({ success: true, id: DELUGE_HASH });
  });

  it("reads free space from core.get_free_space", async () => {
    serve({ ...connected, "core.get_free_space": 549755813888 });
    await expect(client().getFreeSpace()).resolves.toBe(549755813888);
  });

  it("pauses, resumes and removes by hash", async () => {
    serve({
      ...connected,
      "core.pause_torrent": null,
      "core.resume_torrent": null,
      "core.remove_torrent": true,
    });
    await expect(client().pauseDownload(DELUGE_HASH)).resolves.toMatchObject({ success: true });
    await expect(client().resumeDownload(DELUGE_HASH)).resolves.toMatchObject({ success: true });
    await expect(client().removeDownload(DELUGE_HASH, true)).resolves.toMatchObject({
      success: true,
    });
    const remove = safeFetchMock.mock.calls
      .map((c) => bodyJson(c[1] as RequestInit))
      .find((b) => b.method === "core.remove_torrent")!;
    expect(remove.params).toEqual([DELUGE_HASH, true]);
  });
});
