import type { Downloader } from "../../../shared/schema.js";

export const jsonResponse = (body: unknown, init: ResponseInit = {}): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  });

export const xmlResponse = (body: string, init: ResponseInit = {}): Response =>
  new Response(body, { status: 200, headers: { "Content-Type": "text/xml" }, ...init });

export const createDownloader = (overrides: Partial<Downloader> = {}): Downloader => {
  const now = new Date("2026-12-01T00:00:00.000Z");
  return {
    id: "contract-1",
    name: "Contract test",
    type: "sabnzbd",
    url: "http://daemon.lan:8080",
    enabled: true,
    priority: 1,
    port: null,
    useSsl: false,
    urlPath: null,
    username: null,
    password: null,
    downloadPath: null,
    category: null,
    label: null,
    addStopped: false,
    removeCompleted: false,
    postImportCategory: null,
    settings: null,
    allowSelfSignedCertificate: false,
    allowInsecureLan: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
};

/** Parses the request body of a mocked fetch call as JSON. */
export const bodyJson = (init: RequestInit | undefined): Record<string, unknown> =>
  JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
