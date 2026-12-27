import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page } from "@playwright/test";
import { apiDelete, apiSend } from "./helpers";

/**
 * Outside services for the journeys that go through Questarr's own search and download
 * endpoints. Questarr stays real; only the indexer and the torrent client it talks to are
 * replaced, by small servers on loopback (which Questarr allows for self-hosted setups).
 */

export interface FakeRelease {
  title: string;
  /** Magnet link or URL; defaults to a download URL on the fake indexer. */
  link?: string;
  seeders?: number;
  leechers?: number;
  size?: number;
  ageDays?: number;
}

const escapeXml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port))
  );
}

export interface FakeIndexer {
  url: string;
  apiKey: string;
  searches: string[];
  close(): Promise<void>;
}

/**
 * A Torznab indexer that answers searches containing `match` with the given releases, and
 * nothing else. Indexers are global in Questarr, so a journey's indexer must stay silent for
 * the searches of other journeys that run at the same time.
 */
export async function startFakeIndexer(
  match: string,
  releases: FakeRelease[]
): Promise<FakeIndexer> {
  const apiKey = "e2e-indexer-key";
  const searches: string[] = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    res.writeHead(200, { "Content-Type": "application/xml" });
    if (url.searchParams.get("apikey") !== apiKey) {
      return void res.end('<error code="100" description="Incorrect user credentials"/>');
    }
    if (url.searchParams.get("t") === "caps") {
      return void res.end(`<?xml version="1.0" encoding="UTF-8"?>
<caps><server title="E2E Torznab"/><limits max="100" default="50"/>
<searching><search available="yes" supportedParams="q"/></searching>
<categories><category id="4000" name="PC"><subcat id="4050" name="PC/Games"/></category></categories></caps>`);
    }
    const query = url.searchParams.get("q") ?? "";
    searches.push(query);
    const hits = query.toLowerCase().includes(match.toLowerCase()) ? releases : [];
    const items = hits.map((r) => {
      const link = r.link ?? `http://127.0.0.1/download/${encodeURIComponent(r.title)}.torrent`;
      const size = r.size ?? 12_000_000_000;
      const seeders =
        r.seeders === undefined ? "" : `<torznab:attr name="seeders" value="${r.seeders}"/>`;
      const peers =
        r.leechers === undefined ? "" : `<torznab:attr name="peers" value="${r.leechers}"/>`;
      const pub = new Date(Date.now() - (r.ageDays ?? 30) * 86_400_000).toUTCString();
      return `<item><title>${escapeXml(r.title)}</title><guid>${escapeXml(link)}</guid>
<link>${escapeXml(link)}</link><pubDate>${pub}</pubDate><size>${size}</size><category>4050</category>
<enclosure url="${escapeXml(link)}" length="${size}" type="application/x-bittorrent"/>
<torznab:attr name="category" value="4050"/>${seeders}${peers}</item>`;
    });
    res.end(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel><title>E2E</title>
${items.join("\n")}</channel></rss>`);
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}/api`,
    apiKey,
    searches,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

export interface FakeQbittorrent {
  url: string;
  /** Magnet links or URLs the client was asked to add. */
  added: string[];
  close(): Promise<void>;
}

/** The slice of the qBittorrent Web API Questarr uses to send a torrent and read it back. */
export async function startFakeQbittorrent(): Promise<FakeQbittorrent> {
  const added: string[] = [];
  const torrents: { hash: string; name: string; tags: string }[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const json = (data: unknown) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(data));
      };
      switch (url.pathname) {
        case "/api/v2/auth/login":
          res.writeHead(200, { "Set-Cookie": "SID=e2e; Path=/", "Content-Type": "text/plain" });
          return void res.end("Ok.");
        case "/api/v2/app/version":
          res.writeHead(200, { "Content-Type": "text/plain" });
          return void res.end("v4.6.0");
        case "/api/v2/torrents/add": {
          const link =
            /name="urls"\r\n\r\n([^\r]+)/.exec(body)?.[1] ?? /urls=([^&]+)/.exec(body)?.[1];
          const tags = /name="tags"\r\n\r\n([^\r]+)/.exec(body)?.[1] ?? "";
          const target = decodeURIComponent(link ?? "");
          added.push(target);
          const hash = /btih:([0-9a-fA-F]{40})/.exec(target)?.[1]?.toLowerCase();
          if (hash) torrents.push({ hash, name: target, tags });
          res.writeHead(200, { "Content-Type": "text/plain" });
          return void res.end("Ok.");
        }
        case "/api/v2/torrents/info": {
          const tag = url.searchParams.get("tag");
          const hashes = url.searchParams.get("hashes")?.toLowerCase().split("|");
          return json(
            torrents
              .filter((t) => !tag || t.tags.split(",").includes(tag))
              .filter((t) => !hashes || hashes.includes(t.hash))
              .map((t) => ({
                hash: t.hash,
                name: t.name,
                tags: t.tags,
                progress: 0.25,
                state: "downloading",
                size: 1_000_000,
                dlspeed: 1000,
                eta: 600,
                save_path: "/downloads",
                added_on: Math.floor(Date.now() / 1000),
              }))
          );
        }
        case "/api/v2/app/preferences":
          return json({ save_path: "/downloads" });
        default:
          return json([]);
      }
    });
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}`,
    added,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/**
 * Register the fakes as an indexer and a qBittorrent client in Questarr, the way a user would
 * under Settings. The returned function removes both again so other journeys start clean.
 */
export async function connectFakes(
  page: Page,
  options: {
    indexer?: FakeIndexer;
    qbittorrent?: FakeQbittorrent;
    name?: string;
    priority?: number;
  }
): Promise<() => Promise<void>> {
  const created: string[] = [];
  const remove = async () => {
    // Try every delete, so one failure does not leave the other registrations behind.
    const failures: unknown[] = [];
    for (const path of created.splice(0).reverse()) {
      try {
        await apiDelete(page, path);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, "Removing fake registrations failed");
  };
  try {
    const suffix = Math.random().toString(36).slice(2, 7);
    if (options.indexer) {
      const res = await apiSend(page, "POST", "/api/indexers", {
        name: `E2E Indexer ${suffix}`,
        url: options.indexer.url,
        apiKey: options.indexer.apiKey,
        protocol: "torznab",
        categories: ["4050"],
        priority: 1,
        enabled: true,
        allowInsecureLan: true,
      });
      if (!res.ok()) throw new Error(`Adding indexer failed: ${res.status()} ${await res.text()}`);
      created.push(`/api/indexers/${((await res.json()) as { id: string }).id}`);
    }
    if (options.qbittorrent) {
      const res = await apiSend(page, "POST", "/api/downloaders", {
        name: options.name ?? `E2E qBittorrent ${suffix}`,
        type: "qbittorrent",
        url: options.qbittorrent.url,
        username: "admin",
        password: "e2e",
        downloadPath: "/downloads",
        priority: options.priority ?? 1,
        enabled: true,
        allowInsecureLan: true,
      });
      if (!res.ok()) throw new Error(`Adding client failed: ${res.status()} ${await res.text()}`);
      created.push(`/api/downloaders/${((await res.json()) as { id: string }).id}`);
    }
  } catch (error) {
    // A half-registered setup must not leave an indexer behind for the next journey. If the
    // rollback fails too, report both, with the setup error first.
    try {
      await remove();
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], "Setup failed and its rollback failed");
    }
    throw error;
  }
  return remove;
}

/**
 * Teardown that survives a setup which fails halfway: register each step right after it
 * succeeds, and `run()` undoes only what was set up, newest first.
 */
export function createCleanup() {
  const steps: (() => Promise<unknown> | unknown)[] = [];
  return {
    defer(step: () => Promise<unknown> | unknown) {
      steps.push(step);
    },
    async run() {
      // Attempt every step, then report what failed so a leftover record is not silent.
      const failures: unknown[] = [];
      for (const step of steps.splice(0).reverse()) {
        try {
          await step();
        } catch (error) {
          failures.push(error);
        }
      }
      // A soft assertion records the failure without throwing, so it can neither hide the
      // test's own error nor be lost when the test body passed.
      expect.soft(failures.map(String), "e2e cleanup failures").toEqual([]);
    },
  };
}
