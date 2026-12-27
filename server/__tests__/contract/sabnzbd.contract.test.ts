import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  sabAddFileOk,
  sabApiKeyError,
  sabHistory,
  sabHistorySlot,
  sabQueue,
  sabQueueSlot,
  sabVersion,
} from "../fixtures/downloader-responses/index.js";
import { createDownloader, jsonResponse } from "./helpers.js";

const safeFetchMock = vi.fn();

vi.mock("../../logger.js", () => ({
  downloadersLogger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
vi.mock("../../ssrf.js", () => ({
  isSafeUrl: vi.fn().mockResolvedValue(true),
  safeFetch: (...args: unknown[]) => safeFetchMock(...args),
}));

const { SABnzbdClient } = await import("../../downloaders/sabnzbd.js");

const MB = 1024 * 1024;
const GB = 1024 * MB;

const client = () =>
  new SABnzbdClient(createDownloader({ type: "sabnzbd", username: "apikey123" }));

/** Answers `/api?mode=...` the way SABnzbd does, from a table of fixtures. */
function serve(handlers: {
  queue?: () => unknown;
  history?: (params: URLSearchParams) => unknown;
  version?: () => unknown;
  addfile?: () => unknown;
  nzb?: () => Response;
}) {
  safeFetchMock.mockImplementation(async (rawUrl: string) => {
    const url = new URL(rawUrl);
    const mode = url.searchParams.get("mode");
    if (!mode) return handlers.nzb?.() ?? new Response("<nzb/>", { status: 200 });
    const handler = handlers[mode as "queue" | "history" | "version" | "addfile"];
    if (!handler) throw new Error(`unexpected SABnzbd mode ${mode}`);
    return jsonResponse(handler(url.searchParams));
  });
}

beforeEach(() => {
  safeFetchMock.mockReset();
});

describe("SABnzbd contract (recorded responses)", () => {
  it("reports the version from mode=version", async () => {
    serve({ version: () => sabVersion });
    await expect(client().testConnection()).resolves.toEqual({
      success: true,
      message: "Connected to SABnzbd v4.3.2",
    });
  });

  it("sends the API key as a query parameter and asks for JSON", async () => {
    serve({ version: () => sabVersion });
    await client().testConnection();
    const url = new URL(safeFetchMock.mock.calls[0]![0] as string);
    expect(url.pathname).toBe("/api");
    expect(url.searchParams.get("apikey")).toBe("apikey123");
    expect(url.searchParams.get("output")).toBe("json");
  });

  it("treats the error object SABnzbd returns for a bad API key as a failed connection", async () => {
    // SABnzbd answers HTTP 200 with {status:false,error:...} and no version field.
    serve({ version: () => sabApiKeyError });
    const result = await client().testConnection();
    expect(result.success).toBe(false);
  });

  it("maps a downloading queue slot with SABnzbd's string-typed numbers", async () => {
    serve({ queue: () => sabQueue() });
    const status = await client().getDownloadStatus("SABnzbd_nzo_abc123");
    expect(status).toMatchObject({
      id: "SABnzbd_nzo_abc123",
      name: "Some.Game-GRP",
      downloadType: "usenet",
      status: "downloading",
      progress: 50,
      size: 4096 * MB,
      downloaded: 2048 * MB,
      category: "games",
      eta: 23 * 60 + 21,
      downloadSpeed: 1.5 * MB,
    });
  });

  it("never reports a queued job as finished, even at 100 percent", async () => {
    serve({
      queue: () =>
        sabQueue([sabQueueSlot({ percentage: "100", mbleft: "0.00", status: "Downloading" })]),
    });
    const status = await client().getDownloadStatus("SABnzbd_nzo_abc123");
    expect(status?.status).toBe("downloading");
    expect(status?.progress).toBeLessThan(100);
  });

  it.each([
    ["Paused", "paused"],
    ["Verifying", "repairing"],
    ["Repairing", "repairing"],
    ["Extracting", "unpacking"],
    ["Moving", "unpacking"],
    ["Fetching", "downloading"],
    // Statuses SABnzbd documents for queue slots that have no special meaning here.
    ["Queued", "downloading"],
    ["Grabbing", "downloading"],
    ["Propagating", "downloading"],
  ])("maps queue status %s to %s", async (sabStatus, expected) => {
    serve({ queue: () => sabQueue([sabQueueSlot({ status: sabStatus })]) });
    const status = await client().getDownloadStatus("SABnzbd_nzo_abc123");
    expect(status?.status).toBe(expected);
  });

  it("falls back to history for a finished job and reports the completed folder", async () => {
    const done = sabHistorySlot();
    serve({
      queue: () => sabQueue([]),
      history: () => sabHistory([done]),
    });
    const status = await client().getDownloadStatus("SABnzbd_nzo_done01");
    expect(status).toMatchObject({
      id: "SABnzbd_nzo_done01",
      status: "completed",
      progress: 100,
      size: 4294967296,
      category: "games",
      repairStatus: "good",
      unpackStatus: "completed",
    });
  });

  it("surfaces fail_message for a failed history entry", async () => {
    const failed = sabHistorySlot({
      nzo_id: "SABnzbd_nzo_bad01",
      status: "Failed",
      fail_message: "Aborted, cannot be completed - https://sabnzbd.org/not-complete",
    });
    serve({ queue: () => sabQueue([]), history: () => sabHistory([failed]) });
    const status = await client().getDownloadStatus("SABnzbd_nzo_bad01");
    expect(status).toMatchObject({
      status: "error",
      repairStatus: "failed",
      error: "Aborted, cannot be completed - https://sabnzbd.org/not-complete",
    });
  });

  it("looks in the archive bucket when the active history does not hold the job", async () => {
    const archived = sabHistorySlot({ nzo_id: "SABnzbd_nzo_old001" });
    serve({
      queue: () => sabQueue([]),
      history: (params) => sabHistory(params.get("archive") === "1" ? [archived] : []),
    });
    const status = await client().getDownloadStatus("SABnzbd_nzo_old001");
    expect(status?.status).toBe("completed");
  });

  it("returns null for a job that is in neither queue nor history", async () => {
    serve({ queue: () => sabQueue([]), history: () => sabHistory([]) });
    await expect(client().getDownloadStatus("SABnzbd_nzo_missing")).resolves.toBeNull();
  });

  it("lists every queue slot", async () => {
    serve({
      queue: () =>
        sabQueue([
          sabQueueSlot(),
          sabQueueSlot({ nzo_id: "SABnzbd_nzo_def456", filename: "Other", status: "Paused" }),
        ]),
    });
    const all = await client().getAllDownloads();
    expect(all.map((d) => [d.id, d.status])).toEqual([
      ["SABnzbd_nzo_abc123", "downloading"],
      ["SABnzbd_nzo_def456", "paused"],
    ]);
  });

  it("converts diskspace1 (GB, as a decimal string) to bytes", async () => {
    serve({ queue: () => sabQueue() });
    await expect(client().getFreeSpace()).resolves.toBeCloseTo(512.31 * GB, -3);
  });

  it("uploads the fetched NZB through mode=addfile and returns the nzo id", async () => {
    serve({ addfile: () => sabAddFileOk });
    const result = await client().addDownload({
      url: "http://indexer.lan/getnzb?id=1",
      title: "Some.Game-GRP",
      category: "games",
    });
    expect(result).toEqual({
      success: true,
      id: "SABnzbd_nzo_new001",
      message: "NZB added successfully",
    });
    const addCall = safeFetchMock.mock.calls.find((c) => String(c[0]).includes("mode=addfile"));
    const url = new URL(addCall![0] as string);
    expect(url.searchParams.get("cat")).toBe("games");
    expect(url.searchParams.get("nzbname")).toBe("Some.Game-GRP");
    expect((addCall![1] as RequestInit).method).toBe("POST");
  });

  it("treats SABnzbd's duplicate error as success without an id", async () => {
    serve({
      addfile: () => ({ status: false, error: "Duplicate NZB detected, skipped" }),
    });
    const result = await client().addDownload({
      url: "http://indexer.lan/getnzb?id=1",
      title: "Some.Game-GRP",
    });
    expect(result.success).toBe(true);
    expect(result.id).toBeUndefined();
  });

  it("reports the API error when SABnzbd rejects the upload", async () => {
    serve({ addfile: () => sabApiKeyError });
    const result = await client().addDownload({
      url: "http://indexer.lan/getnzb?id=1",
      title: "Some.Game-GRP",
    });
    expect(result).toMatchObject({ success: false, message: "API Key Incorrect" });
  });

  it("reads the download speed in the unit SABnzbd reports (512 K = 512 KB/s)", async () => {
    serve({
      queue: () => sabQueue([sabQueueSlot()], { speed: "512 K", kbpersec: "512.00" }),
    });
    const status = await client().getDownloadStatus("SABnzbd_nzo_abc123");
    expect(status?.downloadSpeed).toBe(512 * 1024);
  });
});

describe("SABnzbd average age", () => {
  it.each([
    ["2d", 2],
    ["12h", 0.5],
    ["36m", 36 / 1440],
    ["-", undefined],
  ])("reports avg_age %s in days", async (raw, expected) => {
    serve({ queue: () => sabQueue([sabQueueSlot({ avg_age: raw })]) });
    const status = await client().getDownloadStatus("SABnzbd_nzo_abc123");
    expect(status?.id).toBe("SABnzbd_nzo_abc123");
    if (expected === undefined) expect(status?.age).toBeUndefined();
    else expect(status?.age).toBeCloseTo(expected, 5);
  });
});
