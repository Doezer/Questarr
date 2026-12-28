import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";

const { store } = vi.hoisted(() => ({ store: new Map<string, string>() }));

vi.mock("../storage.js", () => ({
  storage: {
    getSystemConfig: vi.fn(async (key: string) => store.get(key)),
    setSystemConfig: vi.fn(async (key: string, value: string) => void store.set(key, value)),
  },
}));
vi.mock("../credential-crypto.js", () => ({
  encryptCredential: async (v: string) => v,
  decryptCredential: async (v: string) => v,
}));
vi.mock("../soundtrack.js", () => ({
  scanSoundtrack: async () => [{ id: "t" }],
  musicOnly: (tracks: unknown[]) => tracks,
  AUDIO_MIME_TYPES: { ".flac": "audio/flac" },
  SOUNDTRACK_FOLDER_RE: /soundtrack/i,
}));
vi.mock("fs-extra", () => ({
  default: { stat: async () => ({ isFile: () => false }) },
}));

import {
  mediaServerTimeouts,
  refreshMediaServer,
  requestMediaServerRefreshAfterImport,
  testMediaServer,
  writeMediaServerSettings,
  type MediaServerSettings,
} from "../media-servers.js";

// Real HTTP stubs through the real fetch path, to cover slow, failing and unreachable servers.
let mode: "ok" | "slow" | "error" | "redirect" | "empty" | "huge" = "ok";
const hits: string[] = [];
let server: http.Server;
let base = "";

beforeAll(async () => {
  server = http.createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    if (mode === "slow") return; // never answers
    if (mode === "error") {
      res.writeHead(500).end();
      return;
    }
    if (mode === "redirect") {
      res.writeHead(302, { Location: "https://elsewhere.invalid/" }).end();
      return;
    }
    if (mode === "huge") {
      res.writeHead(200, { "Content-Type": "application/json" });
      // Valid JSON, padded past the limit, so only the size check can reject it.
      res.end(
        JSON.stringify({ MediaContainer: { Directory: [], pad: "x".repeat(3 * 1024 * 1024) } })
      );
      return;
    }
    if (req.url === "/library/sections" && mode === "empty") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ MediaContainer: { Directory: [] } }));
      return;
    }
    if (req.url === "/library/sections") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ MediaContainer: { Directory: [{ key: "2", title: "Music" }] } }));
      return;
    }
    res.writeHead(200).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  mediaServerTimeouts.requestMs = 300;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  store.clear();
  hits.length = 0;
  mode = "ok";
});

const settings = (over: Partial<MediaServerSettings> = {}): MediaServerSettings => ({
  enabled: true,
  url: base,
  secret: "tok",
  libraries: [],
  ...over,
});

describe("against stub servers", () => {
  it("refreshes through the real request path", async () => {
    await refreshMediaServer("plex", settings());
    expect(hits).toEqual(["GET /library/sections", "GET /library/sections/2/refresh"]);
  });

  it("gives up on a slow server instead of hanging", async () => {
    mode = "slow";
    const started = Date.now();
    await expect(refreshMediaServer("plex", settings())).rejects.toThrow(/Could not reach Plex/);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("reports a failing server", async () => {
    mode = "error";
    await expect(testMediaServer("jellyfin", settings())).rejects.toThrow("Jellyfin answered 500");
  });

  it("reports an unreachable server without echoing the address", async () => {
    const dead = settings({ url: "http://127.0.0.1:1" });
    const error = await refreshMediaServer("plex", dead).catch((e: Error) => e);
    expect((error as Error).message).toMatch(/^Could not reach Plex/);
    expect((error as Error).message).not.toContain("127.0.0.1");
  });

  it("explains a redirect instead of following it with the credential", async () => {
    mode = "redirect";
    await expect(testMediaServer("plex", settings())).rejects.toThrow(/redirected the request/);
    expect(hits).toHaveLength(1);
  });

  it("reports a library name that does not exist, after rescanning the others", async () => {
    await expect(
      refreshMediaServer("plex", settings({ libraries: ["Music", "Podcasts"] }))
    ).rejects.toThrow('No library named "Podcasts" (the others were rescanned)');
    expect(hits).toContain("GET /library/sections/2/refresh");
  });

  it("says so when the server has no library to rescan", async () => {
    mode = "empty";
    await expect(refreshMediaServer("plex", settings())).rejects.toThrow(
      "Plex has no libraries to rescan"
    );
  });

  it("refuses an endless or oversized answer instead of buffering it", async () => {
    mode = "huge";
    await expect(refreshMediaServer("plex", settings())).rejects.toThrow(
      "This address does not look like a Plex server"
    );
  });

  it("an outage after an import is recorded and never thrown", async () => {
    mode = "slow";
    await writeMediaServerSettings("plex", settings());
    requestMediaServerRefreshAfterImport("/lib/Game");
    await vi.waitFor(() => expect(store.get("mediaserver.plex.status")).toBeDefined(), {
      timeout: 3000,
    });
    expect(JSON.parse(store.get("mediaserver.plex.status") ?? "{}")).toMatchObject({ ok: false });
  });
});
