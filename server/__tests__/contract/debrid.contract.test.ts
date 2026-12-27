import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  rdTorrentInfo,
  rdTorrentListItem,
  rdUser,
  torboxOk,
  torboxTorrent,
  torboxUser,
} from "../fixtures/downloader-responses/index.js";
import { createDownloader, jsonResponse } from "./helpers.js";

const safeFetchMock = vi.fn();
const getDownloadingMock = vi.fn();

vi.mock("../../logger.js", () => ({
  downloadersLogger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
vi.mock("../../ssrf.js", () => ({
  isSafeUrl: vi.fn().mockResolvedValue(true),
  safeFetch: (...args: unknown[]) => safeFetchMock(...args),
}));
vi.mock("../../storage.js", () => ({
  storage: {
    getDownloadingGameDownloads: (...args: unknown[]) => getDownloadingMock(...args),
    getDdlJobsByDownloader: async () => [],
    updateDownloader: vi.fn(),
  },
}));

const { TorBoxClient } = await import("../../downloaders/torbox.js");
const { RealDebridClient } = await import("../../downloaders/realdebrid.js");

let stagingRoot: string;

beforeEach(async () => {
  safeFetchMock.mockReset();
  getDownloadingMock.mockReset();
  getDownloadingMock.mockResolvedValue([]);
  stagingRoot = await fs.mkdtemp(path.join(os.tmpdir(), "debrid-contract-"));
});

afterEach(async () => {
  await fs.rm(stagingRoot, { recursive: true, force: true });
});

/** Answers by `METHOD pathname` (query string ignored), failing loudly for anything else. */
function serve(routes: Record<string, (url: URL, init?: RequestInit) => Response>) {
  safeFetchMock.mockImplementation(async (rawUrl: string, init?: RequestInit) => {
    const url = new URL(rawUrl);
    const key = `${init?.method ?? "GET"} ${url.pathname}`;
    const route = routes[key];
    if (!route) throw new Error(`unexpected request ${key}`);
    return route(url, init);
  });
}

describe("TorBox contract (recorded responses)", () => {
  // Link-only is TorBox's default mode; most tests below use "local" (files copied to staging).
  const torbox = (settings: string | null = JSON.stringify({ fetchMode: "local" })) =>
    new TorBoxClient(
      createDownloader({
        type: "torbox",
        url: "https://api.torbox.app",
        password: "tb-key",
        downloadPath: stagingRoot,
        category: "games",
        allowInsecureLan: false,
        useSsl: true,
        settings,
      })
    );

  it("checks the key against /user/me and sends it as a bearer token", async () => {
    serve({ "GET /v1/api/user/me": () => jsonResponse(torboxOk(torboxUser)) });
    await expect(torbox().testConnection()).resolves.toEqual({
      success: true,
      message: "Connected to TorBox",
    });
    const init = safeFetchMock.mock.calls[0]![1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tb-key");
  });

  it("reports a rejected key from TorBox's NO_AUTH envelope", async () => {
    serve({
      "GET /v1/api/user/me": () =>
        jsonResponse(
          {
            success: false,
            error: "NO_AUTH",
            detail: "No authorization was provided.",
            data: null,
          },
          { status: 403 }
        ),
    });
    const result = await torbox().testConnection();
    expect(result.success).toBe(false);
    expect(result.message).toContain("API key");
  });

  it("maps a downloading torrent: progress is 0-1, TorBox's phase fills the first half", async () => {
    serve({
      "GET /v1/api/torrents/mylist": () => jsonResponse(torboxOk(torboxTorrent())),
    });
    const status = await torbox().getDownloadStatus("987");
    expect(status).toMatchObject({
      id: "987",
      name: "Some.Game-GRP",
      downloadType: "torrent",
      status: "downloading",
      progress: 20,
      downloadSpeed: 3145728,
      eta: 1200,
      size: 4294967296,
      seeders: 14,
    });
  });

  it("in the default link-only mode shows TorBox's own progress and never reaches 100 early", async () => {
    serve({
      "GET /v1/api/torrents/mylist": () => jsonResponse(torboxOk(torboxTorrent({ progress: 0.4 }))),
    });
    expect((await torbox(null).getDownloadStatus("987"))?.progress).toBe(40);
    serve({
      "GET /v1/api/torrents/mylist": () =>
        jsonResponse(torboxOk(torboxTorrent({ progress: 1, download_finished: false }))),
    });
    expect((await torbox(null).getDownloadStatus("987"))?.progress).toBeLessThan(100);
  });

  it.each([
    ["error", "error"],
    ["failed", "error"],
    ["expired", "error"],
    ["paused", "paused"],
    ["stalled (no seeds)", "downloading"],
    ["metaDL", "downloading"],
    ["checkingResumeData", "downloading"],
    ["uploading", "downloading"],
  ])("maps TorBox download_state '%s' to %s while it is not ready", async (state, expected) => {
    serve({
      "GET /v1/api/torrents/mylist": () =>
        jsonResponse(torboxOk(torboxTorrent({ download_state: state }))),
    });
    expect((await torbox().getDownloadStatus("987"))?.status).toBe(expected);
  });

  it("treats a torrent TorBox cannot find as absent, not as an error", async () => {
    serve({
      "GET /v1/api/torrents/mylist": () =>
        jsonResponse(
          { success: false, error: "ITEM_NOT_FOUND", detail: "Torrent not found.", data: null },
          { status: 404 }
        ),
    });
    await expect(torbox().getDownloadStatus("12345")).resolves.toBeNull();
  });

  it("lists torrents and usenet downloads together", async () => {
    serve({
      "GET /v1/api/torrents/mylist": () => jsonResponse(torboxOk([torboxTorrent()])),
      "GET /v1/api/usenet/mylist": () =>
        jsonResponse(
          torboxOk([torboxTorrent({ id: 55, name: "Some.Usenet.Game", download_state: "paused" })])
        ),
    });
    const all = await torbox().getAllDownloads();
    expect(all.map((d) => [d.name, d.downloadType, d.status])).toEqual([
      ["Some.Game-GRP", "torrent", "downloading"],
      ["Some.Usenet.Game", "usenet", "paused"],
    ]);
  });

  it("keeps torrents visible when the account has no usenet access (HTTP 403 plan refusal)", async () => {
    serve({
      "GET /v1/api/torrents/mylist": () => jsonResponse(torboxOk([torboxTorrent()])),
      "GET /v1/api/usenet/mylist": () =>
        jsonResponse(
          {
            success: false,
            error: "PLAN_RESTRICTED_FEATURE",
            detail: "Usenet needs a Pro plan.",
            data: null,
          },
          { status: 403 }
        ),
    });
    const all = await torbox().getAllDownloads({ throwOnError: true });
    expect(all).toHaveLength(1);
  });

  it("adds a magnet through /torrents/createtorrent and returns the torrent id", async () => {
    serve({
      "POST /v1/api/torrents/createtorrent": () =>
        jsonResponse(
          torboxOk(
            {
              torrent_id: 987,
              name: "Some.Game-GRP",
              hash: "0123456789abcdef0123456789abcdef01234567",
            },
            "Added New Torrent"
          )
        ),
    });
    const result = await torbox().addDownload({
      url: "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Some.Game",
      title: "Some.Game-GRP",
    });
    expect(result).toMatchObject({ success: true, id: "987" });
  });

  it("explains TorBox's DOWNLOAD_NOT_CACHED refusal", async () => {
    serve({
      "POST /v1/api/torrents/createtorrent": () =>
        jsonResponse(
          {
            success: false,
            error: "DOWNLOAD_NOT_CACHED",
            detail: "Download is not cached.",
            data: null,
          },
          { status: 400 }
        ),
    });
    const result = await torbox().addDownload({
      url: "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
      title: "Some.Game-GRP",
    });
    expect(result.success).toBe(false);
    expect(result.message).toContain("not cached");
  });
});

describe("Real-Debrid contract (recorded responses)", () => {
  const realDebrid = () =>
    new RealDebridClient(
      createDownloader({
        type: "realdebrid",
        url: "https://api.real-debrid.com",
        password: "rd-token",
        downloadPath: stagingRoot,
        category: "games",
        allowInsecureLan: false,
        useSsl: true,
      })
    );

  const route =
    (body: unknown, status = 200) =>
    () =>
      jsonResponse(body, { status });

  it("greets a premium account by name", async () => {
    serve({ "GET /rest/1.0/user": route(rdUser) });
    await expect(realDebrid().testConnection()).resolves.toEqual({
      success: true,
      message: "Connected to Real-Debrid as someuser",
    });
  });

  it("refuses a free account", async () => {
    serve({ "GET /rest/1.0/user": route({ ...rdUser, type: "free", premium: 0 }) });
    const result = await realDebrid().testConnection();
    expect(result.success).toBe(false);
    expect(result.message).toContain("not premium");
  });

  it("reports a rejected token (HTTP 401 with Real-Debrid's bad_token body)", async () => {
    serve({
      "GET /rest/1.0/user": route(
        { error: "bad_token", error_details: "token expired", error_code: 8 },
        401
      ),
    });
    const result = await realDebrid().testConnection();
    expect(result.success).toBe(false);
    expect(result.message).toContain("Reconnect");
  });

  it("maps a downloading torrent: list items carry progress as 0-100 and no files", async () => {
    serve({
      "GET /rest/1.0/torrents/info/ABCD1234EFGH5": route(rdTorrentInfo()),
    });
    getDownloadingMock.mockResolvedValue([]);
    const status = await realDebrid().getDownloadStatus("ABCD1234EFGH5");
    expect(status).toMatchObject({
      id: "ABCD1234EFGH5",
      name: "Some.Game-GRP",
      downloadType: "torrent",
      status: "downloading",
      progress: 20,
      downloadSpeed: 3145728,
      size: 4294967296,
      seeders: 20,
    });
  });

  it.each(["magnet_error", "error", "virus", "dead"])(
    "maps Real-Debrid status '%s' to an error",
    async (rdStatus) => {
      serve({
        "GET /rest/1.0/torrents/info/ABCD1234EFGH5": route(rdTorrentInfo({ status: rdStatus })),
      });
      const status = await realDebrid().getDownloadStatus("ABCD1234EFGH5");
      expect(status?.status).toBe("error");
      expect(status?.error).toContain(rdStatus);
    }
  );

  it.each(["magnet_conversion", "queued", "compressing", "uploading"])(
    "keeps Real-Debrid status '%s' in the downloading state",
    async (rdStatus) => {
      serve({
        "GET /rest/1.0/torrents/info/ABCD1234EFGH5": route(rdTorrentInfo({ status: rdStatus })),
      });
      expect((await realDebrid().getDownloadStatus("ABCD1234EFGH5"))?.status).toBe("downloading");
    }
  );

  it("selects all files when the torrent waits for a selection", async () => {
    let selected = false;
    getDownloadingMock.mockResolvedValue([
      { downloaderId: "contract-1", downloadHash: "ABCD1234EFGH5" },
    ]);
    serve({
      "GET /rest/1.0/torrents/info/ABCD1234EFGH5": route(
        rdTorrentInfo({ status: "waiting_files_selection", progress: 0 })
      ),
      "POST /rest/1.0/torrents/selectFiles/ABCD1234EFGH5": () => {
        selected = true;
        return new Response(null, { status: 204 });
      },
    });
    const status = await realDebrid().getDownloadStatus("ABCD1234EFGH5");
    expect(status?.status).toBe("downloading");
    expect(selected).toBe(true);
  });

  it("returns null for a torrent id Real-Debrid does not know (404 unknown_ressource)", async () => {
    serve({
      "GET /rest/1.0/torrents/info/ZZZZ": route({ error: "unknown_ressource", error_code: 7 }, 404),
    });
    await expect(realDebrid().getDownloadStatus("ZZZZ")).resolves.toBeNull();
  });

  it("treats the 204 Real-Debrid sends for an empty account as an empty list", async () => {
    serve({ "GET /rest/1.0/torrents": () => new Response(null, { status: 204 }) });
    await expect(realDebrid().getAllDownloads({ throwOnError: true })).resolves.toEqual([]);
  });

  it("lists torrents from /torrents", async () => {
    serve({
      "GET /rest/1.0/torrents": route([
        rdTorrentListItem(),
        rdTorrentListItem({
          id: "ZYXW9876VUTSR",
          filename: "Broken",
          status: "error",
          progress: 0,
        }),
      ]),
    });
    const all = await realDebrid().getAllDownloads();
    expect(all.map((d) => [d.id, d.status])).toEqual([
      ["ABCD1234EFGH5", "downloading"],
      ["ZYXW9876VUTSR", "error"],
    ]);
  });

  it("adds a magnet and returns the torrent id Real-Debrid assigned", async () => {
    serve({
      "POST /rest/1.0/torrents/addMagnet": route(
        {
          id: "ABCD1234EFGH5",
          uri: "https://api.real-debrid.com/rest/1.0/torrents/info/ABCD1234EFGH5",
        },
        201
      ),
      "POST /rest/1.0/torrents/selectFiles/ABCD1234EFGH5": () =>
        new Response(null, { status: 204 }),
    });
    const result = await realDebrid().addDownload({
      url: "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
      title: "Some.Game-GRP",
    });
    expect(result).toMatchObject({ success: true, id: "ABCD1234EFGH5" });
  });

  it("surfaces Real-Debrid's own error when adding is refused (HTTP 403 infringing_file)", async () => {
    serve({
      "POST /rest/1.0/torrents/addMagnet": route({ error: "infringing_file", error_code: 35 }, 403),
    });
    const result = await realDebrid().addDownload({
      url: "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
      title: "Some.Game-GRP",
    });
    expect(result.success).toBe(false);
  });
});
