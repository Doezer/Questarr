import { beforeEach, describe, expect, it, vi } from "vitest";

import { QB_HASH, qbTorrent } from "../fixtures/downloader-responses/index.js";
import { createDownloader, jsonResponse } from "./helpers.js";

const safeFetchMock = vi.fn();

vi.mock("../../logger.js", () => ({
  downloadersLogger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
vi.mock("../../ssrf.js", () => ({
  isSafeUrl: vi.fn().mockResolvedValue(true),
  safeFetch: (...args: unknown[]) => safeFetchMock(...args),
}));

const { QBittorrentClient } = await import("../../downloaders/qbittorrent.js");

const client = () =>
  new QBittorrentClient(
    createDownloader({
      type: "qbittorrent",
      url: "http://qbit.lan:8080",
      username: "admin",
      password: "adminadmin",
    })
  );

const SID = "SID=Yk3o8mYtV1wAbCdEfGhIjKlM; HttpOnly; SameSite=Strict; path=/";

type Handler = (url: URL, init?: RequestInit) => Response;

/** Answers `/api/v2/<path>` by `METHOD path`, like qBittorrent's WebUI. */
function serve(routes: Record<string, Handler>, login = true) {
  safeFetchMock.mockImplementation(async (rawUrl: string, init?: RequestInit) => {
    const url = new URL(rawUrl);
    const key = `${init?.method ?? "GET"} ${url.pathname}`;
    if (key === "POST /api/v2/auth/login" && login) {
      return new Response("Ok.", { status: 200, headers: { "Set-Cookie": SID } });
    }
    const route = routes[key];
    if (!route) throw new Error(`unexpected request ${key}`);
    return route(url, init);
  });
}

const infoRoute =
  (torrents: unknown[]): Handler =>
  () =>
    jsonResponse(torrents);

beforeEach(() => {
  safeFetchMock.mockReset();
});

describe("qBittorrent contract (recorded responses)", () => {
  it("logs in with a form POST, keeps the SID cookie and reports the version", async () => {
    serve({ "GET /api/v2/app/version": () => new Response("v5.0.2", { status: 200 }) });
    const result = await client().testConnection();
    expect(result.success).toBe(true);
    expect(result.message).toContain("v5.0.2");
    const login = safeFetchMock.mock.calls[0]!;
    expect(String((login[1] as RequestInit).body)).toBe("username=admin&password=adminadmin");
    const versionCall = safeFetchMock.mock.calls[1]!;
    expect(
      String(((versionCall[1] as RequestInit).headers as Record<string, string>).Cookie)
    ).toContain("SID=Yk3o8mYtV1wAbCdEfGhIjKlM");
  });

  it("treats qBittorrent's HTTP 200 'Fails.' login body as a failed login", async () => {
    safeFetchMock.mockResolvedValue(new Response("Fails.", { status: 200 }));
    const result = await client().testConnection();
    expect(result.success).toBe(false);
  });

  it("reports an IP ban (HTTP 403) as a failed login", async () => {
    safeFetchMock.mockResolvedValue(
      new Response(
        "Your IP address has been banned after too many failed authentication attempts.",
        {
          status: 403,
        }
      )
    );
    const result = await client().testConnection();
    expect(result.success).toBe(false);
  });

  it("maps a downloading torrent (progress is 0-1, sizes in bytes)", async () => {
    serve({ "GET /api/v2/torrents/info": infoRoute([qbTorrent()]) });
    const status = await client().getDownloadStatus(QB_HASH);
    expect(status).toMatchObject({
      id: QB_HASH,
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
      ratio: 0.03,
      category: "games",
    });
  });

  it("filters by hash and returns null when qBittorrent answers an empty array", async () => {
    let requestedHashes: string | null = null;
    serve({
      "GET /api/v2/torrents/info": (url) => {
        requestedHashes = url.searchParams.get("hashes");
        return jsonResponse([]);
      },
    });
    await expect(client().getDownloadStatus(QB_HASH)).resolves.toBeNull();
    expect(requestedHashes).toBe(QB_HASH);
  });

  it.each([
    ["downloading", 0.5, "downloading"],
    ["stalledDL", 0.5, "downloading"],
    ["metaDL", 0, "downloading"],
    ["forcedMetaDL", 0, "downloading"],
    ["checkingResumeData", 0.5, "downloading"],
    ["queuedDL", 0, "downloading"],
    ["pausedDL", 0.5, "paused"],
    ["stoppedDL", 0.5, "paused"],
    ["uploading", 1, "seeding"],
    ["stalledUP", 1, "seeding"],
    ["pausedUP", 1, "completed"],
    ["stoppedUP", 1, "completed"],
    ["error", 0.5, "error"],
    ["missingFiles", 0.5, "error"],
    // Files are being relocated: a post-processing phase that must not count as finished,
    // even at 100% progress (the completion check excludes "unpacking").
    ["moving", 1, "unpacking"],
    ["moving", 0.5, "unpacking"],
  ])("maps state %s at progress %s to %s", async (state, progress, expected) => {
    serve({ "GET /api/v2/torrents/info": infoRoute([qbTorrent({ state, progress })]) });
    expect((await client().getDownloadStatus(QB_HASH))?.status).toBe(expected);
  });

  it("drops qBittorrent's 100-day 'no ETA' sentinel (8640000)", async () => {
    serve({ "GET /api/v2/torrents/info": infoRoute([qbTorrent({ eta: 8640000 })]) });
    const status = await client().getDownloadStatus(QB_HASH);
    expect(status?.id).toBe(QB_HASH);
    expect(status?.eta).toBeUndefined();
  });

  it("re-authenticates once when the session cookie expires (HTTP 403 on a data call)", async () => {
    let infoCalls = 0;
    serve({
      "GET /api/v2/torrents/info": () =>
        ++infoCalls === 1
          ? new Response("Forbidden", { status: 403 })
          : jsonResponse([qbTorrent()]),
    });
    const all = await client().getAllDownloads({ throwOnError: true });
    expect(all).toHaveLength(1);
    const logins = safeFetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/auth/login"));
    expect(logins).toHaveLength(2);
  });

  it("lists every torrent", async () => {
    serve({
      "GET /api/v2/torrents/info": infoRoute([
        qbTorrent(),
        qbTorrent({ hash: "f".repeat(40), name: "Other", state: "stalledUP", progress: 1 }),
      ]),
    });
    const all = await client().getAllDownloads();
    expect(all.map((d) => [d.id, d.status])).toEqual([
      [QB_HASH, "downloading"],
      ["f".repeat(40), "seeding"],
    ]);
  });

  it("accepts a magnet add on qBittorrent 4.x ('Ok.') and confirms it through torrents/info", async () => {
    serve({
      "POST /api/v2/torrents/add": () => new Response("Ok.", { status: 200 }),
      "GET /api/v2/torrents/info": infoRoute([qbTorrent()]),
      "POST /api/v2/torrents/addTags": () => new Response("", { status: 200 }),
      "POST /api/v2/torrents/removeTags": () => new Response("", { status: 200 }),
    });
    const result = await client().addDownload({
      url: `magnet:?xt=urn:btih:${QB_HASH}&dn=Some.Game`,
      title: "Some.Game-GRP",
      category: "games",
    });
    expect(result.success).toBe(true);
    expect(result.id).toBe(QB_HASH);
  });

  it("reports a refused add ('Fails.' body) as a failure", async () => {
    serve({
      "POST /api/v2/torrents/add": () => new Response("Fails.", { status: 200 }),
      "GET /api/v2/torrents/info": infoRoute([]),
    });
    const result = await client().addDownload({
      url: `magnet:?xt=urn:btih:${QB_HASH}&dn=Some.Game`,
      title: "Some.Game-GRP",
    });
    expect(result.success).toBe(false);
  });

  it("reads free space from sync/maindata server_state when app/free_space does not exist", async () => {
    serve({
      "GET /api/v2/app/preferences": () => jsonResponse({ save_path: "/downloads/games" }),
      "GET /api/v2/app/free_space": () => new Response("Not Found", { status: 404 }),
      "GET /api/v2/sync/maindata": () =>
        jsonResponse({
          rid: 1,
          full_update: true,
          torrents: {},
          server_state: {
            alltime_dl: 1000,
            connection_status: "connected",
            dl_info_speed: 0,
            free_space_on_disk: 549755813888,
            up_info_speed: 0,
          },
        }),
    });
    await expect(client().getFreeSpace()).resolves.toBe(549755813888);
  });
});
