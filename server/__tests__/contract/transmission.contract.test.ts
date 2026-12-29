import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  TRANSMISSION_HASH,
  transmissionOk,
  transmissionTorrent,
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

const { TransmissionClient } = await import("../../downloaders/transmission.js");

const SESSION = "Zk3oQ8mYtV1wAbCdEfGhIjKlMnOpQrStUvWxYz012345678";

const client = () =>
  new TransmissionClient(
    createDownloader({
      type: "transmission",
      url: "http://transmission.lan:9091",
      username: "admin",
      password: "pw",
      downloadPath: "/downloads/games",
    })
  );

type Rpc = (args: Record<string, unknown>) => unknown;

/**
 * Answers `/transmission/rpc` like the daemon: 409 plus a session id until the client echoes it,
 * and `torrent-get` rows trimmed to the requested `fields` (Transmission never sends more).
 */
function serve(
  methods: Record<string, Rpc | unknown>,
  torrents: Array<Record<string, unknown>> = []
) {
  safeFetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    const headers = init?.headers as Record<string, string>;
    if (headers["X-Transmission-Session-Id"] !== SESSION) {
      return new Response("<h1>409: Conflict</h1>", {
        status: 409,
        headers: { "X-Transmission-Session-Id": SESSION },
      });
    }
    const { method, arguments: args } = bodyJson(init) as {
      method: string;
      arguments: Record<string, unknown>;
    };
    if (method === "torrent-get") {
      const fields = (args.fields as string[]) ?? [];
      const rows = torrents.map((t) =>
        Object.fromEntries(Object.entries(t).filter(([key]) => fields.includes(key)))
      );
      return jsonResponse(transmissionOk({ torrents: rows }));
    }
    const entry = methods[method];
    if (entry === undefined) throw new Error(`unexpected Transmission method ${method}`);
    return jsonResponse(typeof entry === "function" ? (entry as Rpc)(args) : entry);
  });
}

beforeEach(() => {
  safeFetchMock.mockReset();
});

describe("Transmission contract (recorded responses)", () => {
  it("completes the 409 session-id handshake and reports the version", async () => {
    serve({
      "session-get": transmissionOk({
        version: "4.0.5 (a6fe2de0b0)",
        "rpc-version": 17,
        "rpc-version-minimum": 14,
      }),
    });
    await expect(client().testConnection()).resolves.toEqual({
      success: true,
      message: "Connected successfully to Transmission 4.0.5 (a6fe2de0b0)",
    });
    expect(safeFetchMock).toHaveBeenCalledTimes(2);
  });

  it("reports a 401 as an authentication failure", async () => {
    safeFetchMock.mockResolvedValue(
      new Response("401: Unauthorized", {
        status: 401,
        headers: { "WWW-Authenticate": 'Basic realm="Transmission"' },
      })
    );
    const result = await client().testConnection();
    expect(result.success).toBe(false);
    expect(result.message).toContain("Authentication failed");
  });

  it("maps a downloading torrent and identifies it by info hash, not the numeric id", async () => {
    serve({}, [transmissionTorrent()]);
    const status = await client().getDownloadStatus(TRANSMISSION_HASH);
    expect(status).toMatchObject({
      id: TRANSMISSION_HASH,
      name: "Some.Game-GRP",
      status: "downloading",
      progress: 43,
      downloadSpeed: 2097152,
      uploadSpeed: 65536,
      eta: 1800,
      size: 4294967296,
      downloaded: 1825361100,
      seeders: 25,
      leechers: 6,
      category: "games",
    });
  });

  it("returns null for a hash the daemon does not know (empty torrents array)", async () => {
    serve({}, []);
    await expect(client().getDownloadStatus(TRANSMISSION_HASH)).resolves.toBeNull();
  });

  it.each([
    [{ status: 0, percentDone: 0.3 }, "paused"],
    [{ status: 0, percentDone: 1 }, "completed"],
    [{ status: 1 }, "downloading"],
    [{ status: 2 }, "downloading"],
    [{ status: 3 }, "downloading"],
    [{ status: 5, percentDone: 1 }, "seeding"],
    [{ status: 6, percentDone: 1, eta: -1 }, "seeding"],
    [
      { status: 4, errorString: "No data found! Ensure your drives are connected", error: 3 },
      "error",
    ],
  ])("maps %j to %s", async (overrides, expected) => {
    serve({}, [transmissionTorrent(overrides)]);
    expect((await client().getDownloadStatus(TRANSMISSION_HASH))?.status).toBe(expected);
  });

  it("drops the negative eta values Transmission uses for unknown (-1) and unavailable (-2)", async () => {
    for (const eta of [-1, -2]) {
      serve({}, [transmissionTorrent({ eta })]);
      const status = await client().getDownloadStatus(TRANSMISSION_HASH);
      expect(status?.id).toBe(TRANSMISSION_HASH);
      expect(status?.eta).toBeUndefined();
    }
  });

  it("lists every torrent", async () => {
    serve({}, [
      transmissionTorrent(),
      transmissionTorrent({
        id: 8,
        hashString: "f".repeat(40),
        name: "Other",
        status: 6,
        percentDone: 1,
      }),
    ]);
    const all = await client().getAllDownloads();
    expect(all.map((d) => [d.id, d.status])).toEqual([
      [TRANSMISSION_HASH, "downloading"],
      ["f".repeat(40), "seeding"],
    ]);
  });

  it("adds a magnet and returns the info hash from torrent-added", async () => {
    serve({
      "torrent-add": transmissionOk({
        "torrent-added": { id: 9, hashString: TRANSMISSION_HASH, name: "Some.Game-GRP" },
      }),
    });
    const result = await client().addDownload({
      url: `magnet:?xt=urn:btih:${TRANSMISSION_HASH}&dn=Some.Game`,
      title: "Some.Game-GRP",
    });
    expect(result).toMatchObject({ success: true, id: TRANSMISSION_HASH });
  });

  it("treats torrent-duplicate as success", async () => {
    serve({
      "torrent-add": transmissionOk({
        "torrent-duplicate": { id: 9, hashString: TRANSMISSION_HASH, name: "Some.Game-GRP" },
      }),
    });
    const result = await client().addDownload({
      url: `magnet:?xt=urn:btih:${TRANSMISSION_HASH}`,
      title: "Some.Game-GRP",
    });
    expect(result).toMatchObject({ success: true, id: TRANSMISSION_HASH });
  });

  it("reports the daemon's own result string when the add is refused", async () => {
    serve({
      "torrent-add": { arguments: {}, result: "invalid or corrupt torrent file" },
    });
    const result = await client().addDownload({
      url: `magnet:?xt=urn:btih:${TRANSMISSION_HASH}`,
      title: "Some.Game-GRP",
    });
    expect(result.success).toBe(false);
    expect(result.message).toContain("invalid or corrupt torrent file");
  });

  it("reads free space from free-space for the session's download dir", async () => {
    serve({
      "session-get": transmissionOk({ "download-dir": "/downloads/games", version: "4.0.5" }),
      "free-space": transmissionOk({
        path: "/downloads/games",
        "size-bytes": 549755813888,
        total_size: 1099511627776,
      }),
    });
    await expect(client().getFreeSpace()).resolves.toBe(549755813888);
  });
});
