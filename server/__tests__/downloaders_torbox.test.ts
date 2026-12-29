import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { Downloader } from "../../shared/schema.js";

const safeFetchMock = vi.fn();

vi.mock("../logger.js", () => ({
  downloadersLogger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

vi.mock("../ssrf.js", () => ({
  isSafeUrl: vi.fn().mockResolvedValue(true),
  safeFetch: (...args: unknown[]) => safeFetchMock(...args),
}));

const getDownloadingMock = vi.fn();
vi.mock("../storage.js", () => ({
  storage: {
    getDownloadingGameDownloads: (...args: unknown[]) => getDownloadingMock(...args),
    getDdlJobsByDownloader: async () => [],
  },
}));

const { TorBoxClient } = await import("../downloaders/torbox.js");
const { STAGING_MARKER } = await import("../downloaders/debrid-staging.js");

const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ success: true, error: null, detail: "ok", data }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const failure = (error: string, detail: string, status = 400) =>
  new Response(JSON.stringify({ success: false, error, detail, data: null }), {
    status,
    headers: { "Content-Type": "application/json" },
  });

let stagingRoot: string;

const createDownloader = (overrides: Partial<Downloader> = {}): Downloader =>
  ({
    id: "tb-1",
    name: "TorBox",
    type: "torbox",
    url: "https://api.torbox.app",
    enabled: true,
    priority: 1,
    port: null,
    useSsl: true,
    urlPath: null,
    username: null,
    password: "secret-key",
    downloadPath: stagingRoot,
    category: "games",
    label: "Questarr",
    addStopped: false,
    removeCompleted: false,
    postImportCategory: null,
    settings: JSON.stringify({ fetchMode: "local" }),
    allowSelfSignedCertificate: false,
    allowInsecureLan: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  }) as Downloader;

const torrent = (overrides: Record<string, unknown> = {}) => ({
  id: 7,
  hash: "0123456789abcdef0123456789abcdef01234567",
  name: "My Game",
  size: 1000,
  progress: 0.4,
  download_state: "downloading",
  download_finished: false,
  download_present: false,
  download_speed: 5,
  seeds: 3,
  files: [],
  ...overrides,
});

const MAGNET = "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567";

beforeEach(async () => {
  safeFetchMock.mockReset();
  getDownloadingMock.mockReset();
  getDownloadingMock.mockResolvedValue(
    ["7", "8", "9", "nzb5"].map((downloadHash) => ({ downloaderId: "tb-1", downloadHash }))
  );
  stagingRoot = await fs.mkdtemp(path.join(os.tmpdir(), "tb-staging-"));
});

afterEach(async () => {
  await fs.rm(stagingRoot, { recursive: true, force: true });
});

describe("TorBoxClient", () => {
  it("adds a magnet with the API key as a bearer token", async () => {
    safeFetchMock.mockResolvedValueOnce(reply({ torrent_id: 7 }));
    const result = await new TorBoxClient(createDownloader()).addDownload({
      url: MAGNET,
      title: "Game",
    });
    expect(result).toMatchObject({ success: true, id: "7" });
    const [url, init] = safeFetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.torbox.app/v1/api/torrents/createtorrent");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer secret-key");
    expect((init.body as FormData).get("magnet")).toBe(MAGNET);
    expect((init.body as FormData).get("as_queued")).toBe("false");
  });

  it("sends the cached-only and seed options", async () => {
    safeFetchMock.mockResolvedValueOnce(reply({ torrent_id: 7 }));
    const downloader = createDownloader({
      settings: JSON.stringify({ fetchMode: "local", cachedOnly: true, seedMode: "never" }),
    });
    await new TorBoxClient(downloader).addDownload({ url: MAGNET, title: "Game" });
    const body = (safeFetchMock.mock.calls[0] as [string, RequestInit])[1].body as FormData;
    expect(body.get("add_only_if_cached")).toBe("true");
    expect(body.get("seed")).toBe("3");
  });

  it("sends neither option by default", async () => {
    safeFetchMock.mockResolvedValueOnce(reply({ torrent_id: 7 }));
    await new TorBoxClient(createDownloader()).addDownload({ url: MAGNET, title: "Game" });
    const body = (safeFetchMock.mock.calls[0] as [string, RequestInit])[1].body as FormData;
    expect(body.has("add_only_if_cached")).toBe(false);
    expect(body.has("seed")).toBe(false);
  });

  it("explains a cached-only refusal in plain words", async () => {
    safeFetchMock.mockResolvedValueOnce(failure("DOWNLOAD_NOT_CACHED", "raw text", 404));
    const result = await new TorBoxClient(createDownloader()).addDownload({
      url: MAGNET,
      title: "Game",
    });
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/not cached/);
  });

  it("names the active limit and the size limit", async () => {
    safeFetchMock.mockImplementation(async () => failure("ACTIVE_LIMIT", "raw", 429));
    const r1 = await new TorBoxClient(createDownloader()).addDownload({ url: MAGNET, title: "G" });
    expect(r1.message).toMatch(/active download limit/);
    safeFetchMock.mockResolvedValueOnce(failure("DOWNLOAD_TOO_LARGE", "raw"));
    const r2 = await new TorBoxClient(createDownloader()).addDownload({ url: MAGNET, title: "G" });
    expect(r2.message).toMatch(/larger than your TorBox plan/);
  });

  describe("private torrents", () => {
    const torrentFile = (isPrivate: boolean) =>
      Buffer.from(
        `d4:infod6:lengthi5e4:name1:a12:piece lengthi16384e6:pieces20:${"x".repeat(20)}${
          isPrivate ? "7:privatei1e" : ""
        }ee`
      );
    const fileResponse = (isPrivate: boolean) =>
      new Response(torrentFile(isPrivate), { status: 200 });

    it("refuses a private .torrent by default", async () => {
      const fetchSpy = vi
        .spyOn(await import("../downloaders/utils.js"), "fetchWithMagnetDetection")
        .mockResolvedValue({ response: fileResponse(true) });
      const result = await new TorBoxClient(createDownloader()).addDownload({
        url: "https://indexer.example/t.torrent",
        title: "G",
      });
      expect(result.success).toBe(false);
      expect(result.message).toMatch(/private tracker/);
      expect(safeFetchMock).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
    });

    it("still refuses a private .torrent that parse-torrent cannot read", async () => {
      const fetchSpy = vi
        .spyOn(await import("../downloaders/utils.js"), "fetchWithMagnetDetection")
        .mockResolvedValue({
          response: new Response(Buffer.from("d4:infod4:name1:a7:privatei1eee"), { status: 200 }),
        });
      const result = await new TorBoxClient(createDownloader()).addDownload({
        url: "https://indexer.example/t.torrent",
        title: "G",
      });
      expect(result.success).toBe(false);
      expect(result.message).toMatch(/private tracker/);
      fetchSpy.mockRestore();
    });

    it("refuses an unreadable .torrent without the private marker", async () => {
      const fetchSpy = vi
        .spyOn(await import("../downloaders/utils.js"), "fetchWithMagnetDetection")
        .mockResolvedValue({
          response: new Response(Buffer.from("d4:infod4:name1:aee"), { status: 200 }),
        });
      const result = await new TorBoxClient(createDownloader()).addDownload({
        url: "https://indexer.example/t.torrent",
        title: "G",
      });
      expect(result.success).toBe(false);
      expect(result.message).toMatch(/Could not read/);
      expect(safeFetchMock).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
    });

    it("sends a private .torrent when explicitly allowed", async () => {
      const fetchSpy = vi
        .spyOn(await import("../downloaders/utils.js"), "fetchWithMagnetDetection")
        .mockResolvedValue({ response: fileResponse(true) });
      safeFetchMock.mockResolvedValueOnce(reply({ torrent_id: 7 }));
      const downloader = createDownloader({
        settings: JSON.stringify({ fetchMode: "local", allowPrivate: true }),
      });
      const result = await new TorBoxClient(downloader).addDownload({
        url: "https://indexer.example/t.torrent",
        title: "G",
      });
      expect(result.success).toBe(true);
      fetchSpy.mockRestore();
    });

    it("sends a public .torrent", async () => {
      const fetchSpy = vi
        .spyOn(await import("../downloaders/utils.js"), "fetchWithMagnetDetection")
        .mockResolvedValue({ response: fileResponse(false) });
      safeFetchMock.mockResolvedValueOnce(reply({ torrent_id: 7 }));
      const result = await new TorBoxClient(createDownloader()).addDownload({
        url: "https://indexer.example/t.torrent",
        title: "G",
      });
      expect(result.success).toBe(true);
      fetchSpy.mockRestore();
    });
  });

  it("reports a queued torrent as not started", async () => {
    safeFetchMock.mockResolvedValueOnce(reply({ queued_id: 3 }));
    const result = await new TorBoxClient(createDownloader()).addDownload({
      url: MAGNET,
      title: "Game",
    });
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/queued/);
  });

  it("surfaces TorBox's own error text", async () => {
    safeFetchMock.mockResolvedValueOnce(failure("DIFF_ISSUE", "You have too many downloads"));
    const result = await new TorBoxClient(createDownloader()).addDownload({
      url: MAGNET,
      title: "Game",
    });
    expect(result).toMatchObject({ success: false });
    expect(result.message).toContain("You have too many downloads");
  });

  it("refuses to add without a staging path or an API key", async () => {
    const noPath = await new TorBoxClient(createDownloader({ downloadPath: null })).addDownload({
      url: MAGNET,
      title: "Game",
    });
    const noKey = await new TorBoxClient(createDownloader({ password: "" })).addDownload({
      url: MAGNET,
      title: "Game",
    });
    expect(noPath.success).toBe(false);
    expect(noKey.success).toBe(false);
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it("tests the connection and reports a rejected key", async () => {
    safeFetchMock.mockResolvedValueOnce(reply({ email: "x@example.com", plan: 2 }));
    expect(await new TorBoxClient(createDownloader()).testConnection()).toMatchObject({
      success: true,
    });
    // The account's e-mail address is never echoed.
    safeFetchMock.mockResolvedValueOnce(reply({ email: "x@example.com" }));
    expect((await new TorBoxClient(createDownloader()).testConnection()).message).not.toContain(
      "example.com"
    );

    safeFetchMock.mockResolvedValueOnce(failure("BAD_TOKEN", "bad", 403));
    const rejected = await new TorBoxClient(createDownloader()).testConnection();
    expect(rejected).toMatchObject({ success: false });
    expect(rejected.message).toMatch(/API key/);
  });

  it("maps TorBox states to a status", async () => {
    safeFetchMock.mockResolvedValueOnce(reply(torrent()));
    expect(await new TorBoxClient(createDownloader()).getDownloadStatus("7")).toMatchObject({
      status: "downloading",
      progress: 20,
      category: "games",
    });

    safeFetchMock.mockResolvedValueOnce(reply(torrent({ id: 8, download_state: "error" })));
    expect(await new TorBoxClient(createDownloader()).getDownloadStatus("8")).toMatchObject({
      status: "error",
    });

    safeFetchMock.mockResolvedValueOnce(reply(torrent({ id: 9, download_state: "paused" })));
    expect(await new TorBoxClient(createDownloader()).getDownloadStatus("9")).toMatchObject({
      status: "paused",
    });
  });

  it("returns null for a torrent TorBox does not have", async () => {
    safeFetchMock.mockResolvedValueOnce(failure("ITEM_NOT_FOUND", "not found", 404));
    expect(await new TorBoxClient(createDownloader()).getDownloadStatus("7")).toBeNull();
    // A server error is not "not found".
    safeFetchMock.mockResolvedValueOnce(new Response("boom", { status: 502 }));
    await expect(
      new TorBoxClient(createDownloader()).getDownloadStatus("7", { throwOnError: true })
    ).rejects.toThrow(/HTTP 502/);
  });

  it("copies the files locally and only then reports completion", async () => {
    const finished = torrent({
      download_state: "completed",
      download_finished: true,
      download_present: true,
      progress: 1,
      size: 11,
      files: [
        { id: 1, name: "My Game/setup.exe", short_name: "setup.exe", size: 5 },
        { id: 2, name: "My Game/data/pack.bin", short_name: "pack.bin", size: 6 },
      ],
    });
    safeFetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/torrents/mylist")) return reply(finished);
      if (url.includes("/torrents/requestdl")) {
        const fileId = new URL(url).searchParams.get("file_id");
        return reply(`https://cdn.example/file-${fileId}`);
      }
      return new Response(url.endsWith("file-1") ? "12345" : "123456", { status: 200 });
    });

    const client = new TorBoxClient(createDownloader());
    const first = await client.getDownloadStatus("7");
    expect(first?.status).toBe("downloading");

    await vi.waitFor(() => fs.access(path.join(stagingRoot, "7", STAGING_MARKER)));
    const done = await client.getDownloadStatus("7");
    expect(done).toMatchObject({ status: "completed", progress: 100, linkOnly: false });
    expect(await fs.readFile(path.join(stagingRoot, "7", "My Game", "setup.exe"), "utf8")).toBe(
      "12345"
    );
    expect(
      await fs.readFile(path.join(stagingRoot, "7", "My Game", "data", "pack.bin"), "utf8")
    ).toBe("123456");

    const details = await client.getDownloadDetails("7");
    expect(details?.downloadDir).toBe(path.join(stagingRoot, "7"));
    expect(details?.files.map((file) => file.name)).toEqual([
      "My Game/setup.exe",
      "My Game/data/pack.bin",
    ]);

    // The key goes in the query of requestdl only, never into a later request's URL.
    const requestdl = safeFetchMock.mock.calls
      .map(([url]) => url as string)
      .find((url) => url.includes("/torrents/requestdl"));
    expect(new URL(requestdl as string).searchParams.get("token")).toBe("secret-key");
  });

  it("never publishes completion for a short copy", async () => {
    const finished = torrent({
      id: 8,
      download_finished: true,
      download_present: true,
      progress: 1,
      size: 5,
      files: [{ id: 1, name: "g/a.bin", size: 5 }],
    });
    safeFetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/torrents/mylist")) return reply(finished);
      if (url.includes("/torrents/requestdl")) return reply("https://cdn.example/f");
      return new Response("123", { status: 200 });
    });
    const client = new TorBoxClient(createDownloader());
    await client.getDownloadStatus("8");
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect(fs.access(path.join(stagingRoot, "8", STAGING_MARKER))).rejects.toThrow();
    expect((await client.getDownloadStatus("8"))?.status).toBe("downloading");
  });

  it("does not copy torrents Questarr never added", async () => {
    getDownloadingMock.mockResolvedValue([]);
    safeFetchMock.mockResolvedValue(
      reply(torrent({ download_finished: true, download_present: true, progress: 1 }))
    );
    const status = await new TorBoxClient(createDownloader()).getDownloadStatus("7");
    expect(status?.status).toBe("paused");
    expect(safeFetchMock).toHaveBeenCalledTimes(1);
  });

  it("lists every torrent of the account", async () => {
    safeFetchMock
      .mockResolvedValueOnce(reply([torrent(), torrent({ id: 8, name: "Other" })]))
      .mockResolvedValueOnce(reply([]));
    const all = await new TorBoxClient(createDownloader()).getAllDownloads();
    expect(all.map((d) => d.id)).toEqual(["7", "8"]);
    const url = new URL(safeFetchMock.mock.calls[0]?.[0] as string);
    expect(url.pathname).toBe("/v1/api/torrents/mylist");
  });

  describe("usenet", () => {
    const NZB_URL = "https://indexer.example/get/abc.nzb";

    it("uploads an NZB it fetched itself and prefixes the id", async () => {
      safeFetchMock
        .mockResolvedValueOnce(new Response('<?xml version="1.0"?><nzb></nzb>', { status: 200 }))
        .mockResolvedValueOnce(reply({ usenetdownload_id: 5 }));
      const result = await new TorBoxClient(createDownloader()).addDownload({
        url: NZB_URL,
        title: "Game",
        downloadType: "usenet",
        password: "pw",
      });
      expect(result).toMatchObject({ success: true, id: "nzb5" });
      const [url, init] = safeFetchMock.mock.calls[1] as [string, RequestInit];
      expect(url).toBe("https://api.torbox.app/v1/api/usenet/createusenetdownload");
      const body = init.body as FormData;
      expect(body.get("name")).toBe("Game");
      expect(body.get("password")).toBe("pw");
      expect(body.get("file")).toBeInstanceOf(Blob);
      expect(body.get("link")).toBeNull();
    });

    it("reports a queued NZB as not started and a failed fetch", async () => {
      safeFetchMock
        .mockResolvedValueOnce(new Response('<?xml version="1.0"?><nzb></nzb>', { status: 200 }))
        .mockResolvedValueOnce(reply({ queued_id: 9 }));
      const queued = await new TorBoxClient(createDownloader()).addDownload({
        url: NZB_URL,
        title: "Game",
        downloadType: "usenet",
      });
      expect(queued.success).toBe(false);

      safeFetchMock.mockResolvedValueOnce(new Response("no", { status: 404 }));
      const missing = await new TorBoxClient(createDownloader()).addDownload({
        url: NZB_URL,
        title: "Game",
        downloadType: "usenet",
      });
      expect(missing.success).toBe(false);
    });

    it("refuses a response that is not an NZB", async () => {
      safeFetchMock.mockResolvedValueOnce(new Response("<html>login</html>", { status: 200 }));
      const result = await new TorBoxClient(createDownloader()).addDownload({
        url: NZB_URL,
        title: "Game",
        downloadType: "usenet",
      });
      expect(result.success).toBe(false);
      expect(safeFetchMock).toHaveBeenCalledTimes(1);
    });

    it("stops reading an oversized NZB", async () => {
      const big = new Response("<nzb>" + "x".repeat(26 * 1024 * 1024), { status: 200 });
      safeFetchMock.mockResolvedValueOnce(big);
      const result = await new TorBoxClient(createDownloader()).addDownload({
        url: NZB_URL,
        title: "Game",
        downloadType: "usenet",
      });
      expect(result).toMatchObject({ success: false, message: "The NZB is too large" });
      expect(safeFetchMock).toHaveBeenCalledTimes(1);
    });

    it("keeps the usenet refusal visible when usenet downloads are tracked", async () => {
      safeFetchMock
        .mockResolvedValueOnce(reply([torrent()]))
        .mockResolvedValueOnce(failure("PLAN_RESTRICTED_FEATURE", "no usenet", 403));
      await expect(
        new TorBoxClient(createDownloader()).getAllDownloads({ throwOnError: true })
      ).rejects.toThrow();
    });

    it("refuses an NZB link that carries an API key over plain HTTP", async () => {
      const result = await new TorBoxClient(createDownloader()).addDownload({
        url: "http://indexer.example/get/abc.nzb?apikey=secret",
        title: "Game",
        downloadType: "usenet",
      });
      expect(result.success).toBe(false);
      expect(safeFetchMock).not.toHaveBeenCalled();
    });

    it("accepts a UTF-16 NZB with a byte order mark", async () => {
      const utf16 = Buffer.concat([
        Buffer.from([0xff, 0xfe]),
        Buffer.from('<?xml version="1.0"?><nzb></nzb>', "utf16le"),
      ]);
      safeFetchMock
        .mockResolvedValueOnce(new Response(utf16, { status: 200 }))
        .mockResolvedValueOnce(reply({ usenetdownload_id: 6 }));
      const result = await new TorBoxClient(createDownloader()).addDownload({
        url: NZB_URL,
        title: "Game",
        downloadType: "usenet",
      });
      expect(result).toMatchObject({ success: true, id: "nzb6" });
    });

    it("accepts an NZB with a long XML preamble", async () => {
      const preamble = "<!-- " + "x".repeat(8000) + " -->";
      safeFetchMock
        .mockResolvedValueOnce(
          new Response(`<?xml version="1.0"?>${preamble}<NZB></NZB>`, { status: 200 })
        )
        .mockResolvedValueOnce(reply({ usenetdownload_id: 3 }));
      const result = await new TorBoxClient(createDownloader()).addDownload({
        url: NZB_URL,
        title: "Game",
        downloadType: "usenet",
      });
      expect(result).toMatchObject({ success: true, id: "nzb3" });
    });

    it("keeps torrents listed when the usenet list fails and no usenet is tracked", async () => {
      getDownloadingMock.mockResolvedValue([{ downloaderId: "tb-1", downloadHash: "7" }]);
      safeFetchMock
        .mockResolvedValueOnce(reply([torrent()]))
        .mockResolvedValueOnce(new Response("boom", { status: 500 }));
      const all = await new TorBoxClient(createDownloader()).getAllDownloads({
        throwOnError: true,
      });
      expect(all.map((d) => d.id)).toEqual(["7"]);
    });

    it("reads status from the usenet list", async () => {
      safeFetchMock.mockResolvedValueOnce(reply(torrent({ id: 5 })));
      const status = await new TorBoxClient(createDownloader()).getDownloadStatus("nzb5");
      expect(status).toMatchObject({ id: "nzb5", downloadType: "usenet", status: "downloading" });
      const url = new URL(safeFetchMock.mock.calls[0]?.[0] as string);
      expect(url.pathname).toBe("/v1/api/usenet/mylist");
    });

    it("lists torrents and usenet downloads together, and survives a usenet failure", async () => {
      safeFetchMock
        .mockResolvedValueOnce(reply([torrent()]))
        .mockResolvedValueOnce(reply([torrent({ id: 5, name: "Nzb" })]));
      const all = await new TorBoxClient(createDownloader()).getAllDownloads();
      expect(all.map((d) => d.id)).toEqual(["7", "nzb5"]);

      getDownloadingMock.mockResolvedValue([{ downloaderId: "tb-1", downloadHash: "7" }]);
      safeFetchMock
        .mockResolvedValueOnce(reply([torrent()]))
        .mockResolvedValueOnce(failure("PLAN_RESTRICTED_FEATURE", "no usenet", 403));
      const torrentsOnly = await new TorBoxClient(createDownloader()).getAllDownloads();
      expect(torrentsOnly.map((d) => d.id)).toEqual(["7"]);
    });

    it("does not hide a usenet list failure, and rejects a non-numeric NZB id", async () => {
      safeFetchMock
        .mockResolvedValueOnce(reply([torrent()]))
        .mockResolvedValueOnce(new Response("boom", { status: 500 }));
      await expect(
        new TorBoxClient(createDownloader()).getAllDownloads({ throwOnError: true })
      ).rejects.toThrow();

      safeFetchMock
        .mockResolvedValueOnce(new Response('<?xml version="1.0"?><nzb></nzb>', { status: 200 }))
        .mockResolvedValueOnce(reply({ usenetdownload_id: null }));
      const result = await new TorBoxClient(createDownloader()).addDownload({
        url: NZB_URL,
        title: "Game",
        downloadType: "usenet",
      });
      expect(result.success).toBe(false);
    });

    it("copies finished usenet files into a nzb-prefixed staging folder", async () => {
      const done = torrent({
        id: 5,
        progress: 1,
        download_state: "cached",
        download_finished: true,
        download_present: true,
        size: 4,
        files: [{ id: 1, name: "Game/setup.bin", short_name: "setup.bin", size: 4 }],
      });
      safeFetchMock.mockImplementation(async (input: string) => {
        const url = new URL(input);
        if (url.pathname === "/v1/api/usenet/mylist") return reply([done]);
        if (url.pathname === "/v1/api/usenet/requestdl") {
          expect(url.searchParams.get("usenet_id")).toBe("5");
          return reply("https://cdn.torbox.app/file");
        }
        if (url.hostname === "cdn.torbox.app") return new Response("abcd", { status: 200 });
        return reply([]);
      });
      const client = new TorBoxClient(createDownloader());
      await client.getDownloadStatus("nzb5");
      const deadline = Date.now() + 5000;
      let status = await client.getDownloadStatus("nzb5");
      while (status?.status !== "completed" && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
        status = await client.getDownloadStatus("nzb5");
      }
      expect(status?.status).toBe("completed");
      await fs.access(path.join(stagingRoot, "nzb5", STAGING_MARKER));
    });

    it("removes a usenet download through the usenet control endpoint", async () => {
      safeFetchMock.mockResolvedValueOnce(reply(null));
      const removed = await new TorBoxClient(createDownloader()).removeDownload("nzb5");
      expect(removed.success).toBe(true);
      const [url, init] = safeFetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("https://api.torbox.app/v1/api/usenet/controlusenetdownload");
      expect(JSON.parse(init.body as string)).toEqual({ operation: "delete", usenet_id: 5 });
    });
  });

  it("retries after a rate limit", async () => {
    safeFetchMock
      .mockResolvedValueOnce(new Response("slow down", { status: 429 }))
      .mockResolvedValueOnce(reply(torrent()));
    const status = await new TorBoxClient(createDownloader()).getDownloadStatus("7");
    expect(status?.status).toBe("downloading");
    expect(safeFetchMock).toHaveBeenCalledTimes(2);
  });

  it("removes a torrent and its staged copy, and treats an unknown one as removed", async () => {
    await fs.mkdir(path.join(stagingRoot, "7"), { recursive: true });
    safeFetchMock.mockResolvedValueOnce(reply(null));
    const removed = await new TorBoxClient(createDownloader()).removeDownload("7", true);
    expect(removed.success).toBe(true);
    const [, init] = safeFetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ operation: "delete", torrent_id: 7 });
    await expect(fs.access(path.join(stagingRoot, "7"))).rejects.toThrow();

    safeFetchMock.mockResolvedValueOnce(failure("ITEM_NOT_FOUND", "gone", 404));
    expect((await new TorBoxClient(createDownloader()).removeDownload("8")).success).toBe(true);

    expect((await new TorBoxClient(createDownloader()).removeDownload("../etc")).success).toBe(
      false
    );
  });

  it("cannot pause or resume", async () => {
    const client = new TorBoxClient(createDownloader());
    expect((await client.pauseDownload("7")).success).toBe(false);
    expect((await client.resumeDownload("7")).success).toBe(false);
  });
  describe("link-only mode", () => {
    const linkOnly = () =>
      createDownloader({
        downloadPath: null,
        settings: JSON.stringify({ fetchMode: "linkOnly" }),
      });
    const ready = (files: Array<{ id: number; name: string; size: number }>) =>
      torrent({
        download_state: "cached",
        download_finished: true,
        download_present: true,
        progress: 1,
        files,
      });

    it("works without a staging path", async () => {
      safeFetchMock.mockResolvedValue(reply({ torrent_id: 7 }));
      const client = new TorBoxClient(linkOnly());
      expect((await client.addDownload({ url: MAGNET, title: "My Game" })).success).toBe(true);
      safeFetchMock.mockResolvedValue(reply({}));
      expect((await client.testConnection()).success).toBe(true);
    });

    it("reports a ready torrent as completed without copying anything", async () => {
      safeFetchMock.mockImplementation(async () =>
        reply(ready([{ id: 1, name: "a.bin", size: 5 }]))
      );
      const client = new TorBoxClient(linkOnly());
      const status = await client.getDownloadStatus("7");
      expect(status).toMatchObject({ status: "completed", progress: 100, linkOnly: true });
      // Only the status lookup: no requestdl, no file copy.
      expect(safeFetchMock).toHaveBeenCalledTimes(1);
      const details = await client.getDownloadDetails("7");
      expect(details?.downloadDir).toBeUndefined();
    });

    it("still deletes earlier staged copies when removing with files", async () => {
      const dir = path.join(stagingRoot, "7");
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, "a.bin"), "x");
      safeFetchMock.mockImplementation(async () => reply({}));
      const client = new TorBoxClient(
        createDownloader({ settings: JSON.stringify({ fetchMode: "linkOnly" }) })
      );
      expect((await client.removeDownload("7", true)).success).toBe(true);
      await expect(fs.stat(dir)).rejects.toThrow();
    });

    it("never reports an unfinished torrent as 100 %", async () => {
      safeFetchMock.mockImplementation(async () =>
        reply(torrent({ progress: 0.996, download_finished: false }))
      );
      const status = await new TorBoxClient(linkOnly()).getDownloadStatus("7");
      expect(status).toMatchObject({ status: "downloading", progress: 99 });
    });

    it("is link-only when no mode is stored", async () => {
      const client = new TorBoxClient(createDownloader({ downloadPath: null, settings: null }));
      safeFetchMock.mockResolvedValue(
        reply(
          torrent({
            download_state: "cached",
            download_finished: true,
            download_present: true,
            progress: 1,
            files: [{ id: 1, name: "a.bin", size: 10 }],
          })
        )
      );
      expect(await client.getDownloadStatus("7")).toMatchObject({
        status: "completed",
        linkOnly: true,
      });
    });

    it("keeps the local flow when the mode is explicitly local", async () => {
      const client = new TorBoxClient(createDownloader());
      safeFetchMock.mockResolvedValue(reply(torrent({ download_state: "downloading" })));
      expect((await client.getDownloadStatus("7"))?.linkOnly).toBeUndefined();
    });

    it("requests a direct link for one file and a zip for several", async () => {
      const client = new TorBoxClient(linkOnly());
      safeFetchMock.mockImplementation(async (url: string) =>
        url.includes("/torrents/mylist")
          ? reply(ready([{ id: 4, name: "a.bin", size: 5 }]))
          : reply("https://cdn.example/one")
      );
      expect(await client.getRemoteDownloadUrl("7")).toBe("https://cdn.example/one");
      const single = new URL(safeFetchMock.mock.calls.at(-1)?.[0] as string);
      expect(single.searchParams.get("file_id")).toBe("4");
      expect(single.searchParams.get("zip_link")).toBeNull();

      safeFetchMock.mockImplementation(async (url: string) =>
        url.includes("/torrents/mylist")
          ? reply(
              ready([
                { id: 1, name: "a.bin", size: 5 },
                { id: 2, name: "b.bin", size: 5 },
              ])
            )
          : reply("https://cdn.example/zip")
      );
      expect(await client.getRemoteDownloadUrl("7")).toBe("https://cdn.example/zip");
      const zip = new URL(safeFetchMock.mock.calls.at(-1)?.[0] as string);
      expect(zip.searchParams.get("zip_link")).toBe("true");
      expect(zip.searchParams.get("file_id")).toBeNull();
    });

    it("gives no link while the torrent is not ready", async () => {
      safeFetchMock.mockResolvedValue(reply(torrent()));
      expect(await new TorBoxClient(linkOnly()).getRemoteDownloadUrl("7")).toBeNull();
    });
  });
});
