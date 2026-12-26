import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  nzbgetGroup,
  nzbgetHistoryItem,
  nzbgetStatus,
  xmlRpcFault,
  xmlRpcResponse,
} from "../fixtures/downloader-responses/index.js";
import { createDownloader, xmlResponse } from "./helpers.js";

const safeFetchMock = vi.fn();

vi.mock("../../logger.js", () => ({
  downloadersLogger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
vi.mock("../../ssrf.js", () => ({
  isSafeUrl: vi.fn().mockResolvedValue(true),
  safeFetch: (...args: unknown[]) => safeFetchMock(...args),
}));

const { NZBGetClient } = await import("../../downloaders/nzbget.js");

const MB = 1024 * 1024;

const client = () =>
  new NZBGetClient(
    createDownloader({
      type: "nzbget",
      url: "http://nzbget.lan:6789",
      username: "nzbget",
      password: "tegbzn6789",
    })
  );

/** Answers NZBGet's `/xmlrpc` endpoint from a table of method name to JS value. */
function serve(methods: Record<string, unknown>) {
  safeFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (!String(url).endsWith("/xmlrpc")) return new Response("<nzb/>", { status: 200 });
    const method = /<methodName>([^<]+)<\/methodName>/.exec(String(init?.body))?.[1] ?? "";
    if (!(method in methods)) return xmlResponse(xmlRpcFault(1, `Invalid procedure ${method}`));
    return xmlResponse(xmlRpcResponse(methods[method]));
  });
}

beforeEach(() => {
  safeFetchMock.mockReset();
});

describe("NZBGet contract (recorded responses)", () => {
  it("reports the version string", async () => {
    serve({ version: "21.1" });
    await expect(client().testConnection()).resolves.toEqual({
      success: true,
      message: "Connected to NZBGet v21.1",
    });
  });

  it("authenticates with HTTP Basic", async () => {
    serve({ version: "21.1" });
    await client().testConnection();
    const headers = (safeFetchMock.mock.calls[0]![1] as RequestInit).headers as Record<
      string,
      string
    >;
    expect(headers.Authorization).toBe(
      `Basic ${Buffer.from("nzbget:tegbzn6789").toString("base64")}`
    );
  });

  it("turns an XML-RPC fault into a failed connection", async () => {
    safeFetchMock.mockResolvedValue(xmlResponse(xmlRpcFault(401, "Access denied")));
    const result = await client().testConnection();
    expect(result.success).toBe(false);
    expect(result.message).toContain("Access denied");
  });

  it("reports a 401 from the web server as a failed connection", async () => {
    safeFetchMock.mockResolvedValue(new Response("Unauthorized", { status: 401 }));
    const result = await client().testConnection();
    expect(result.success).toBe(false);
    expect(result.message).toContain("401");
  });

  it("maps a downloading group from listgroups (sizes in MB, no per-group rate)", async () => {
    serve({ listgroups: [nzbgetGroup()] });
    const status = await client().getDownloadStatus("42");
    expect(status).toMatchObject({
      id: "42",
      name: "Some.Game-GRP",
      downloadType: "usenet",
      status: "downloading",
      progress: 50,
      size: 4096 * MB,
      downloaded: 2048 * MB,
      category: "games",
    });
    // listgroups has no DownloadRate field; the speed must be absent, not NaN.
    expect(status?.downloadSpeed ?? 0).not.toBeNaN();
    expect(status?.eta ?? 0).not.toBeNaN();
  });

  it("maps a paused group", async () => {
    serve({ listgroups: [nzbgetGroup({ Status: "PAUSED" })] });
    expect((await client().getDownloadStatus("42"))?.status).toBe("paused");
  });

  it.each(["QUEUED", "PP_QUEUED", "LOADING_PARS", "VERIFYING_SOURCES", "EXECUTING_SCRIPT"])(
    "keeps a group in %s out of the completed state",
    async (nzbgetStatusName) => {
      serve({ listgroups: [nzbgetGroup({ Status: nzbgetStatusName })] });
      const status = await client().getDownloadStatus("42");
      expect(status?.status).not.toBe("completed");
      expect(status?.status).not.toBe("error");
    }
  );

  // Real bug (Doezer/Questarr-mgmt#158): NZBGet's documented listgroups
  // Status values are REPAIRING and UNPACKING (plus VERIFYING_REPAIRED, RENAMING, MOVING).
  // The client only recognises "POST_PROCESSING" plus a PostInfoText match, a value NZBGet does
  // not emit, so repair and unpack phases are reported as "downloading". Flip these to plain
  // `it` when the client maps the documented statuses.
  it.fails("maps the documented REPAIRING status to repairing", async () => {
    serve({
      listgroups: [nzbgetGroup({ Status: "REPAIRING", PostInfoText: "Repairing" })],
    });
    expect((await client().getDownloadStatus("42"))?.status).toBe("repairing");
  });

  it.fails("maps the documented UNPACKING status to unpacking", async () => {
    serve({
      listgroups: [nzbgetGroup({ Status: "UNPACKING", PostInfoText: "Unpacking" })],
    });
    expect((await client().getDownloadStatus("42"))?.status).toBe("unpacking");
  });

  it("falls back to history for a finished job", async () => {
    serve({ listgroups: [], history: [nzbgetHistoryItem()] });
    const status = await client().getDownloadStatus("41");
    expect(status).toMatchObject({
      id: "41",
      name: "Other.Game-GRP",
      status: "completed",
      progress: 100,
      size: 4096 * MB,
      category: "games",
      repairStatus: "good",
      unpackStatus: "completed",
    });
  });

  it("explains a history failure from the Status detail suffix", async () => {
    serve({
      listgroups: [],
      history: [
        nzbgetHistoryItem({
          NZBID: 43,
          Status: "FAILURE/HEALTH",
          ParStatus: "FAILURE",
          UnpackStatus: "NONE",
        }),
      ],
    });
    const status = await client().getDownloadStatus("43");
    expect(status?.status).toBe("error");
    expect(status?.error).toContain("too many articles are missing");
  });

  it("reports a manually deleted job as an error rather than a success", async () => {
    serve({
      listgroups: [],
      history: [nzbgetHistoryItem({ NZBID: 44, Status: "DELETED/MANUAL", DeleteStatus: "MANUAL" })],
    });
    const status = await client().getDownloadStatus("44");
    expect(status?.status).toBe("error");
  });

  it("accepts the other success suffixes NZBGet emits (SUCCESS/GOOD, SUCCESS/UNPACK)", async () => {
    serve({
      listgroups: [],
      history: [
        nzbgetHistoryItem({ NZBID: 45, Status: "SUCCESS/GOOD" }),
        nzbgetHistoryItem({ NZBID: 46, Status: "SUCCESS/UNPACK" }),
      ],
    });
    expect((await client().getDownloadStatus("45"))?.status).toBe("completed");
    expect((await client().getDownloadStatus("46"))?.status).toBe("completed");
  });

  it("returns the final directory of a completed job in the details", async () => {
    serve({ listgroups: [], history: [nzbgetHistoryItem()] });
    const details = await client().getDownloadDetails("41");
    expect(details?.downloadDir).toBe("/downloads/dst/games/Other.Game-GRP");
  });

  it("returns null for an unknown id", async () => {
    serve({ listgroups: [], history: [] });
    await expect(client().getDownloadStatus("999")).resolves.toBeNull();
  });

  it("lists the queue", async () => {
    serve({
      listgroups: [nzbgetGroup(), nzbgetGroup({ NZBID: 43, Status: "PAUSED" })],
    });
    const all = await client().getAllDownloads();
    expect(all.map((d) => [d.id, d.status])).toEqual([
      ["42", "downloading"],
      ["43", "paused"],
    ]);
  });

  it("reads free space from the status call", async () => {
    serve({ status: nzbgetStatus });
    await expect(client().getFreeSpace()).resolves.toBe(512000 * MB);
  });

  it("appends the NZB and returns the new NZBID", async () => {
    serve({ append: 77 });
    const result = await client().addDownload({
      url: "http://indexer.lan/getnzb?id=1",
      title: "Some.Game-GRP",
      category: "games",
    });
    expect(result).toEqual({ success: true, id: "77", message: "NZB added successfully" });
    const appendCall = safeFetchMock.mock.calls.find((c) => String(c[0]).endsWith("/xmlrpc"))!;
    const body = String((appendCall[1] as RequestInit).body);
    expect(body).toContain("<methodName>append</methodName>");
    expect(body).toContain("<string>games</string>");
  });

  it("reports a failed append (NZBGet returns 0 when it rejects the file)", async () => {
    serve({ append: 0 });
    const result = await client().addDownload({
      url: "http://indexer.lan/getnzb?id=1",
      title: "Some.Game-GRP",
    });
    expect(result.success).toBe(false);
  });

  it("pauses, resumes and removes through editqueue", async () => {
    serve({ editqueue: true });
    await expect(client().pauseDownload("42")).resolves.toMatchObject({ success: true });
    await expect(client().resumeDownload("42")).resolves.toMatchObject({ success: true });
    await expect(client().removeDownload("42")).resolves.toMatchObject({ success: true });
    const commands = safeFetchMock.mock.calls.map(
      (c) => /<string>(Group\w+)<\/string>/.exec(String((c[1] as RequestInit).body))?.[1]
    );
    expect(commands).toEqual(["GroupPause", "GroupResume", "GroupDelete"]);
  });
});
