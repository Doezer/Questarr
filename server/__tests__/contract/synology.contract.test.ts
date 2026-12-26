import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  synoApiInfoLegacy,
  synoError,
  synoLegacyTask,
  synoLoginOk,
  synoOk,
  synoTaskList,
} from "../fixtures/downloader-responses/index.js";
import { createDownloader, jsonResponse } from "./helpers.js";

const safeFetchMock = vi.fn();
const fetchWithMagnetDetectionMock = vi.fn();

vi.mock("../../logger.js", () => ({
  downloadersLogger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
vi.mock("../../ssrf.js", () => ({
  isSafeUrl: vi.fn().mockResolvedValue(true),
  safeFetch: (...args: unknown[]) => safeFetchMock(...args),
}));
vi.mock("../../downloaders/utils.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../downloaders/utils.js")>();
  return {
    ...actual,
    fetchWithMagnetDetection: (...args: unknown[]) => fetchWithMagnetDetectionMock(...args),
  };
});

const { SynologyDownloadStationClient } = await import("../../downloaders/synology.js");

const client = (overrides = {}) =>
  new SynologyDownloadStationClient(
    createDownloader({
      type: "synology",
      url: "http://nas.lan:5000",
      username: "admin",
      password: "s3cret",
      downloadPath: "downloads/games",
      ...overrides,
    })
  );

type Handler = (params: URLSearchParams, init?: RequestInit) => unknown;

/** Answers `/webapi/<path>?api=...&method=...` by `api.method`, like DSM's CGI dispatcher. */
function serve(handlers: Record<string, Handler | unknown>) {
  safeFetchMock.mockImplementation(async (rawUrl: string, init?: RequestInit) => {
    const url = new URL(rawUrl);
    const params = url.searchParams;
    const key = `${params.get("api")}.${params.get("method")}`;
    const entry = handlers[key];
    if (entry === undefined) throw new Error(`unexpected Synology call ${key}`);
    return jsonResponse(typeof entry === "function" ? (entry as Handler)(params, init) : entry);
  });
}

const base = {
  "SYNO.API.Info.query": synoApiInfoLegacy,
  "SYNO.API.Auth.login": synoLoginOk,
  "SYNO.API.Auth.logout": synoOk({}),
};

beforeEach(() => {
  safeFetchMock.mockReset();
  fetchWithMagnetDetectionMock.mockReset();
});

describe("Synology Download Station contract (recorded responses)", () => {
  it("discovers the APIs, logs in with the documented session and logs out", async () => {
    serve(base);
    await expect(client().testConnection()).resolves.toMatchObject({ success: true });
    const calls = safeFetchMock.mock.calls.map((c) => new URL(c[0] as string));
    const login = calls.find((u) => u.searchParams.get("method") === "login")!;
    expect(login.pathname).toBe("/webapi/auth.cgi");
    expect(login.searchParams.get("session")).toBe("DownloadStation");
    expect(login.searchParams.get("format")).toBe("sid");
    // Asks for the highest Auth version the NAS supports, capped by what it advertises (6).
    expect(login.searchParams.get("version")).toBe("6");
    expect(calls.at(-1)!.searchParams.get("method")).toBe("logout");
  });

  it.each([
    [400, "No such account or incorrect password"],
    [402, "Permission denied"],
    [403, "2-step verification code required"],
  ])("reports a failed login (error code %i) as a failed connection", async (code) => {
    serve({ ...base, "SYNO.API.Auth.login": synoError(code) });
    const result = await client().testConnection();
    expect(result.success).toBe(false);
  });

  it("fails when the NAS does not expose Download Station at all", async () => {
    serve({
      ...base,
      "SYNO.API.Info.query": synoOk({
        "SYNO.API.Auth": { maxVersion: 6, minVersion: 1, path: "auth.cgi" },
      }),
    });
    const result = await client().testConnection();
    expect(result.success).toBe(false);
  });

  it("lists tasks with transfer figures in bytes and bytes per second", async () => {
    serve({
      ...base,
      "SYNO.DownloadStation.Task.list": synoTaskList([
        synoLegacyTask(),
        synoLegacyTask({
          id: "dbid_124",
          title: "Seeded.Game",
          status: "seeding",
          additional: {
            detail: { destination: "downloads/games" },
            transfer: {
              size_downloaded: 1048576000,
              size_uploaded: 2097152000,
              speed_download: 0,
              speed_upload: 524288,
            },
          },
        }),
      ]),
    });
    const all = await client().getAllDownloads();
    expect(all).toHaveLength(2);
    expect(all[0]).toMatchObject({
      id: "dbid_123",
      name: "Some.Game-GRP",
      status: "downloading",
      progress: 50,
      downloadSpeed: 1048576,
      size: 1048576000,
      downloaded: 524288000,
      eta: 500,
    });
    expect(all[1]).toMatchObject({
      id: "dbid_124",
      status: "seeding",
      ratio: 2,
      uploadSpeed: 524288,
    });
  });

  it.each([
    ["waiting", "downloading"],
    ["downloading", "downloading"],
    ["paused", "paused"],
    ["finishing", "downloading"],
    ["finished", "completed"],
    ["hash_checking", "downloading"],
    ["seeding", "seeding"],
    ["filehosting_waiting", "downloading"],
    ["extracting", "downloading"],
    ["error", "error"],
  ])("maps Download Station status %s to %s", async (raw, expected) => {
    serve({
      ...base,
      "SYNO.DownloadStation.Task.getinfo": synoTaskList([synoLegacyTask({ status: raw })]),
    });
    const status = await client().getDownloadStatus("dbid_123");
    expect(status?.status).toBe(expected);
  });

  it("asks getinfo for the detail, transfer and tracker blocks with the session id", async () => {
    serve({
      ...base,
      "SYNO.DownloadStation.Task.getinfo": synoTaskList([synoLegacyTask()]),
    });
    await client().getDownloadStatus("dbid_123");
    const getinfo = safeFetchMock.mock.calls
      .map((c) => new URL(c[0] as string))
      .find((u) => u.searchParams.get("method") === "getinfo")!;
    expect(getinfo.pathname).toBe("/webapi/DownloadStation/task.cgi");
    expect(getinfo.searchParams.get("id")).toBe("dbid_123");
    expect(getinfo.searchParams.get("additional")).toBe("detail,transfer,tracker");
    expect(getinfo.searchParams.get("_sid")).toBe("xYzSessionId123");
  });

  it("returns null when getinfo answers with an empty task list", async () => {
    serve({ ...base, "SYNO.DownloadStation.Task.getinfo": synoTaskList([]) });
    await expect(client().getDownloadStatus("dbid_999")).resolves.toBeNull();
  });

  it("returns files, trackers and the magnet hash in the details", async () => {
    const task = synoLegacyTask();
    (task.additional as Record<string, unknown>).file = [
      {
        filename: "Some.Game/game.iso",
        priority: "normal",
        size: 1048576000,
        size_downloaded: 524288000,
        wanted: true,
      },
      {
        filename: "Some.Game/readme.txt",
        priority: "skip",
        size: 10,
        size_downloaded: 0,
        wanted: false,
      },
    ];
    (task.additional as Record<string, unknown>).tracker = [
      {
        url: "udp://tracker.example:1337/announce",
        status: "Success",
        seeds: 10,
        peers: 2,
        update_timer: 600,
      },
    ];
    serve({ ...base, "SYNO.DownloadStation.Task.getinfo": synoTaskList([task]) });
    const details = await client().getDownloadDetails("dbid_123");
    expect(details?.hash).toBe("0123456789abcdef0123456789abcdef01234567");
    expect(details?.downloadDir).toBe("downloads/games");
    expect(details?.files).toHaveLength(2);
    expect(details?.files?.[1]).toMatchObject({ wanted: false });
    expect(details?.trackers?.[0]?.url).toBe("udp://tracker.example:1337/announce");
  });

  it("logs in again once when the session expires (error 106) and retries the call", async () => {
    let listCalls = 0;
    let loginCalls = 0;
    serve({
      ...base,
      "SYNO.API.Auth.login": () => {
        loginCalls++;
        return synoOk({ sid: `sid-${loginCalls}` });
      },
      "SYNO.DownloadStation.Task.list": () =>
        ++listCalls === 1 ? synoError(106) : synoTaskList([synoLegacyTask()]),
    });
    const all = await client().getAllDownloads();
    expect(all).toHaveLength(1);
    expect(loginCalls).toBe(2);
  });

  it("does not loop forever when the session keeps being rejected", async () => {
    serve({ ...base, "SYNO.DownloadStation.Task.list": synoError(106) });
    await expect(client().getAllDownloads({ throwOnError: true })).rejects.toThrow();
    const logins = safeFetchMock.mock.calls.filter((c) => String(c[0]).includes("method=login"));
    expect(logins).toHaveLength(2);
  });

  it("creates a magnet task with the configured destination and returns its task id", async () => {
    serve({
      ...base,
      "SYNO.DownloadStation.Task.create": (params) => {
        expect(params.get("destination")).toBe("downloads/games");
        return synoOk({ task_id: ["dbid_200"] });
      },
    });
    const result = await client().addDownload({
      url: "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
      title: "Some.Game",
    });
    expect(result).toMatchObject({ success: true, id: "dbid_200" });
  });

  it("falls back to the NAS default destination when none is configured", async () => {
    serve({
      ...base,
      "SYNO.DownloadStation.Info.getconfig": synoOk({
        default_destination: "downloads/default",
        emule_default_destination: "downloads/emule",
      }),
      "SYNO.DownloadStation.Task.create": (params) => {
        expect(params.get("destination")).toBe("downloads/default");
        return synoOk({ task_id: ["dbid_201"] });
      },
    });
    const result = await client({ downloadPath: null }).addDownload({
      url: "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
      title: "Some.Game",
    });
    expect(result).toMatchObject({ success: true, id: "dbid_201" });
  });

  // Real bug (Doezer/Questarr-mgmt#159): addDownload() does
  // `return createUrlDownload(...)` without `await` inside its try block, so a refused create
  // call rejects the promise instead of resolving `{ success: false, message }` like every
  // other client does. Flip to a plain `it` once the `return` is awaited.
  it.fails("resolves a failed result when the create call is refused", async () => {
    serve({
      ...base,
      // 408 File does not exist, 403 Destination denied: DSM answers HTTP 200 with success:false.
      "SYNO.DownloadStation.Task.create": synoError(403),
    });
    const result = await client().addDownload({
      url: "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
      title: "Some.Game",
    });
    expect(result.success).toBe(false);
  });

  it("pauses, resumes and deletes by task id", async () => {
    serve({
      ...base,
      "SYNO.DownloadStation.Task.pause": synoOk([{ error: 0, id: "dbid_123" }]),
      "SYNO.DownloadStation.Task.resume": synoOk([{ error: 0, id: "dbid_123" }]),
      "SYNO.DownloadStation.Task.delete": synoOk([{ error: 0, id: "dbid_123" }]),
    });
    await expect(client().pauseDownload("dbid_123")).resolves.toMatchObject({ success: true });
    await expect(client().resumeDownload("dbid_123")).resolves.toMatchObject({ success: true });
    await expect(client().removeDownload("dbid_123", true)).resolves.toMatchObject({
      success: true,
    });
  });

  it("returns 0 free space, without throwing, when FileStation.Info has no space fields", async () => {
    // The documented SYNO.FileStation.Info.get answer carries hostname and capability flags only.
    serve({
      ...base,
      "SYNO.FileStation.Info.get": synoOk({
        hostname: "nas",
        is_manager: true,
        support_sharing: true,
        support_vfs: true,
        support_virtual: { enable_iso_mount: true, enable_remote_mount: true },
        support_virtual_protocol: ["cifs", "nfs", "iso"],
        system_codepage: "enu",
        uid: 1026,
      }),
    });
    await expect(client().getFreeSpace()).resolves.toBe(0);
  });
});
