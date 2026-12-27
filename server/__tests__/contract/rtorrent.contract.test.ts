import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  RT_HASH,
  rtRow,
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

const { RTorrentClient } = await import("../../downloaders/rtorrent.js");

const client = () =>
  new RTorrentClient(
    createDownloader({
      type: "rtorrent",
      url: "http://rtorrent.lan:8080",
      username: "user",
      password: "pw",
    })
  );

/** rTorrent (0.9.8) encodes integers as <i8>, not <i4>. */
const rtorrentResponse = (value: unknown) =>
  xmlResponse(xmlRpcResponse(value).replace(/<(\/?)i4>/g, "<$1i8>"));

function serve(methods: Record<string, unknown>) {
  safeFetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    const method = /<methodName>([^<]+)<\/methodName>/.exec(String(init?.body))?.[1] ?? "";
    if (!(method in methods)) {
      return xmlResponse(xmlRpcFault(-506, `Method '${method}' not defined`));
    }
    return rtorrentResponse(methods[method]);
  });
}

beforeEach(() => {
  safeFetchMock.mockReset();
});

describe("rTorrent contract (recorded responses)", () => {
  it("reports the client version", async () => {
    serve({ "system.client_version": "0.9.8" });
    await expect(client().testConnection()).resolves.toEqual({
      success: true,
      message: "Connected to rTorrent v0.9.8",
    });
  });

  it("turns an XML-RPC fault into a failed connection", async () => {
    safeFetchMock.mockResolvedValue(xmlResponse(xmlRpcFault(-501, "Could not find method.")));
    const result = await client().testConnection();
    expect(result.success).toBe(false);
    expect(result.message).toContain("Could not find method");
  });

  it("reports a web server 401 as an authentication failure", async () => {
    safeFetchMock.mockResolvedValue(
      new Response("Unauthorized", {
        status: 401,
        headers: { "WWW-Authenticate": 'Basic realm="rtorrent"' },
      })
    );
    const result = await client().testConnection();
    expect(result.success).toBe(false);
    expect(result.message).toContain("Authentication failed");
  });

  it("maps a downloading row from d.multicall2 (ratio is x1000, ids are upper-case hashes)", async () => {
    serve({ "d.multicall2": [rtRow()] });
    const all = await client().getAllDownloads();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      id: RT_HASH,
      name: "Some.Game-GRP",
      status: "downloading",
      progress: 42,
      downloadSpeed: 2097152,
      uploadSpeed: 65536,
      size: 4294967296,
      downloaded: 1825361100,
      seeders: 4,
      leechers: 1,
      ratio: 0.03,
      category: "games",
    });
  });

  it.each([
    [{ state: 1, complete: 1, completed: 4294967296 }, "seeding"],
    [{ state: 0, complete: 1, completed: 4294967296 }, "completed"],
    [{ state: 0, complete: 0 }, "paused"],
    [{ state: 1, complete: 0, message: "Tracker: [Failed to connect to server]" }, "error"],
  ])("maps %j to %s", async (overrides, expected) => {
    serve({ "d.multicall2": [rtRow(overrides)] });
    expect((await client().getAllDownloads())[0]?.status).toBe(expected);
  });

  it("looks a download up case-insensitively by hash", async () => {
    serve({ "d.multicall2": [rtRow()] });
    const status = await client().getDownloadStatus(RT_HASH.toLowerCase());
    expect(status?.name).toBe("Some.Game-GRP");
  });

  it("returns null for a hash that is not in the main view", async () => {
    serve({ "d.multicall2": [rtRow()] });
    await expect(client().getDownloadStatus("f".repeat(40))).resolves.toBeNull();
  });

  it("returns an empty list for an empty view", async () => {
    serve({ "d.multicall2": [] });
    await expect(client().getAllDownloads()).resolves.toEqual([]);
  });

  it("starts a magnet with load.start and returns the info hash", async () => {
    serve({ "load.start": 0 });
    const result = await client().addDownload({
      url: `magnet:?xt=urn:btih:${RT_HASH.toLowerCase()}&dn=Some.Game`,
      title: "Some.Game-GRP",
      category: "games",
    });
    expect(result.success).toBe(true);
    expect(result.id?.toLowerCase()).toBe(RT_HASH.toLowerCase());
    const body = String((safeFetchMock.mock.calls[0]![1] as RequestInit).body);
    expect(body).toContain("<methodName>load.start</methodName>");
    expect(body).toContain("d.custom1.set=games");
  });
});
