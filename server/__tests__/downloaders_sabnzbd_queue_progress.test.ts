import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Downloader } from "../../shared/schema.js";

vi.mock("../logger.js", () => ({
  downloadersLogger: {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock("../ssrf.js", () => ({
  isSafeUrl: vi.fn().mockResolvedValue(true),
  safeFetch: vi.fn(),
  resolveSafeAddress: vi.fn().mockResolvedValue({ address: "127.0.0.1", family: 4 }),
}));

const { SABnzbdClient } = await import("../downloaders/sabnzbd.js");

const createDownloader = (): Downloader => {
  const now = new Date("2024-01-01T00:00:00.000Z");
  return {
    id: "sab-queue-progress",
    name: "SABnzbd",
    type: "sabnzbd",
    url: "sab.local",
    enabled: true,
    priority: 1,
    port: null,
    useSsl: false,
    urlPath: null,
    username: "api-key",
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
  };
};

const queueResponse = (status: string, percentage = "100") =>
  ({
    ok: true,
    json: async () => ({
      queue: {
        speed: "0",
        slots: [
          {
            nzo_id: "job",
            filename: "Some.Game-GROUP",
            status,
            percentage,
            mb: "100",
            mbleft: "0",
            timeleft: "0:00:00",
            cat: "games",
            avg_age: "1d",
          },
        ],
      },
    }),
  }) as Response;

// A job that is still in the SABnzbd queue is never "done": it only gets a storage
// path once post-processing finishes and it moves to history (issue #1458).
describe("SABnzbdClient queue jobs at 100%", () => {
  let client: InstanceType<typeof SABnzbdClient>;
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    client = new SABnzbdClient(createDownloader());
    fetchSpy = vi.spyOn(
      client as unknown as { fetchWithFallback: (...args: unknown[]) => Promise<Response> },
      "fetchWithFallback"
    );
  });

  it("never reports 100% progress while the job is still in the queue", async () => {
    fetchSpy.mockResolvedValueOnce(queueResponse("Downloading"));
    const status = await client.getDownloadStatus("job");
    expect(status?.status).toBe("downloading");
    expect(status?.progress).toBeLessThan(100);
  });

  it.each([
    ["Verifying", "repairing"],
    ["Checking", "repairing"],
    ["QuickCheck", "repairing"],
    ["Repairing", "repairing"],
    ["Extracting", "unpacking"],
    ["Moving", "unpacking"],
    ["Running", "unpacking"],
  ])("maps the queue status %s to %s", async (sabStatus, expected) => {
    fetchSpy.mockResolvedValueOnce(queueResponse(sabStatus));
    const status = await client.getDownloadStatus("job");
    expect(status?.status).toBe(expected);
    expect(status?.progress).toBeLessThan(100);
  });
});
