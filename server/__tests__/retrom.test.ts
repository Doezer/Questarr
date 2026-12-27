import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

const { store, mockStorage, safeFetchMock } = vi.hoisted(() => {
  const store = new Map<string, string>();
  return {
    store,
    mockStorage: {
      getSystemConfig: vi.fn(async (key: string) => store.get(key)),
      setSystemConfigBatch: vi.fn(async (entries: { key: string; value: string }[]) => {
        for (const { key, value } of entries) store.set(key, value);
      }),
    },
    safeFetchMock: vi.fn(),
  };
});

vi.mock("../storage.js", () => ({ storage: mockStorage }));
vi.mock("../ssrf.js", () => ({ safeFetch: safeFetchMock }));
vi.mock("../middleware.js", () => ({
  sensitiveEndpointLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import {
  parseGrpcWebTrailers,
  parseRetromIgdbIds,
  grpcWebMessages,
  readRetromSettings,
  requestRetromScanAfterImport,
  retromClient,
  writeRetromSettings,
} from "../retrom.js";
import { retromRouter } from "../routes/retrom.js";

function trailerFrame(text: string): Uint8Array {
  const payload = new TextEncoder().encode(text);
  const frame = new Uint8Array(5 + payload.length);
  frame[0] = 0x80;
  frame[4] = payload.length;
  frame.set(payload, 5);
  return frame;
}

const grpcResponse = (status: string, message = "") =>
  new Response(
    trailerFrame(`grpc-status: ${status}\r\n${message ? `grpc-message: ${message}\r\n` : ""}`),
    {
      status: 200,
    }
  );

async function configure(values: Record<string, string> = {}) {
  store.clear();
  store.set("retrom.enabled", "true");
  store.set("retrom.url", "http://retrom.lan:5101/");
  for (const [key, value] of Object.entries(values)) store.set(`retrom.${key}`, value);
}

beforeEach(() => {
  vi.clearAllMocks();
  store.clear();
});

describe("Retrom settings", () => {
  it("defaults to disabled with scanning on, and trims the URL", async () => {
    expect(await readRetromSettings()).toEqual({
      enabled: false,
      url: "",
      scanAfterImport: true,
      syncOwned: false,
    });
    await writeRetromSettings({ enabled: true, url: " http://retrom:5101/// " });
    expect(await readRetromSettings()).toMatchObject({ enabled: true, url: "http://retrom:5101" });
  });
});

describe("gRPC-web", () => {
  it("parses trailers out of the response body", () => {
    const trailers = parseGrpcWebTrailers(
      trailerFrame("grpc-status: 14\r\ngrpc-message: down\r\n")
    );
    expect(trailers.get("grpc-status")).toBe("14");
    expect(trailers.get("grpc-message")).toBe("down");
  });

  it("calls UpdateLibrary with an empty gRPC-web frame", async () => {
    safeFetchMock.mockResolvedValue(grpcResponse("0"));
    await retromClient.updateLibrary({ url: "http://retrom.lan:5101" });
    const [url, init] = safeFetchMock.mock.calls[0];
    expect(url).toBe("http://retrom.lan:5101/retrom.LibraryService/UpdateLibrary");
    expect(init.method).toBe("POST");
    expect(init.timeoutMs).toBe(10_000);
    expect(init.headers["Content-Type"]).toBe("application/grpc-web+proto");
    expect(Array.from(init.body)).toEqual([0, 0, 0, 0, 0]);
  });

  it("reports a non-zero gRPC status, an HTTP error and a non-gRPC answer", async () => {
    safeFetchMock.mockResolvedValueOnce(grpcResponse("14", "unavailable"));
    await expect(retromClient.testConnection({ url: "http://r" })).rejects.toThrow(/status 14/);
    safeFetchMock.mockResolvedValueOnce(new Response("nope", { status: 502 }));
    await expect(retromClient.testConnection({ url: "http://r" })).rejects.toThrow(/HTTP 502/);
    safeFetchMock.mockResolvedValueOnce(new Response("<html>", { status: 200 }));
    await expect(retromClient.testConnection({ url: "http://r" })).rejects.toThrow(/gRPC/);
  });

  it("accepts a trailers-only response whose status is in the headers", async () => {
    safeFetchMock.mockResolvedValue(
      new Response(null, { status: 200, headers: { "grpc-status": "0" } })
    );
    await expect(retromClient.testConnection({ url: "http://r" })).resolves.toBeUndefined();
  });
});

describe("ownership listing", () => {
  const varint = (n: number) => {
    const out: number[] = [];
    let v = n;
    while (v > 127) {
      out.push((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    out.push(v);
    return out;
  };
  // GameMetadata { game_id = 1, igdb_id = 7 } wrapped as GetGamesResponse.metadata (field 2).
  const metadata = (gameId: number, igdbId?: number) => {
    const inner = [0x08, ...varint(gameId), ...(igdbId ? [0x38, ...varint(igdbId)] : [])];
    return [0x12, inner.length, ...inner];
  };
  const dataFrame = (payload: number[]) => {
    const frame = new Uint8Array(5 + payload.length);
    frame[4] = payload.length;
    frame.set(payload, 5);
    return frame;
  };

  it("reads IGDB ids from the metadata of a GetGames answer", () => {
    const message = Uint8Array.from([
      0x0a,
      2,
      0x08,
      1, // a Game (field 1) is skipped
      ...metadata(1, 1942),
      ...metadata(2),
      ...metadata(3, 300_000),
    ]);
    expect([...parseRetromIgdbIds([message])].sort((a, b) => a - b)).toEqual([1942, 300_000]);
  });

  it("refuses a game list that is cut off or malformed instead of returning part of it", async () => {
    const good = Uint8Array.from(metadata(1, 7));
    expect(() => parseRetromIgdbIds([good.subarray(0, good.length - 1)])).toThrow(/cannot read/);
    // The outer length is complete but the nested metadata ends in a truncated tag.
    expect(() =>
      parseRetromIgdbIds([Uint8Array.from([0x12, 0x05, 0x08, 0x01, 0x38, 0x07, 0x80])])
    ).toThrow(/cannot read/);
    expect(() => grpcWebMessages(dataFrame(metadata(1, 7)).subarray(0, 8))).toThrow(/incomplete/);
  });

  it("refuses an answer that is far too large", async () => {
    safeFetchMock.mockResolvedValue(
      new Response("x", { status: 200, headers: { "content-length": String(1 << 30) } })
    );
    await expect(retromClient.listIgdbIds({ url: "http://retrom.lan:5101" })).rejects.toThrow(
      /too large/
    );
  });

  it("asks for metadata and returns the ids, ignoring the trailer frame", async () => {
    const body = new Uint8Array([
      ...dataFrame(metadata(1, 7)),
      ...trailerFrame("grpc-status: 0\r\n"),
    ]);
    expect(grpcWebMessages(body)).toHaveLength(1);
    safeFetchMock.mockResolvedValue(new Response(body, { status: 200 }));
    const ids = await retromClient.listIgdbIds({ url: "http://retrom.lan:5101" });
    expect([...ids]).toEqual([7]);
    const [url, init] = safeFetchMock.mock.calls[0];
    expect(url).toBe("http://retrom.lan:5101/retrom.GameService/GetGames");
    expect(Array.from(init.body)).toEqual([0, 0, 0, 0, 2, 0x18, 1]);
  });
});

describe("post-import update", () => {
  it("does nothing when disabled or switched off", async () => {
    for (const values of [{ enabled: "false" }, { scanAfterImport: "false" }]) {
      await configure(values);
      mockStorage.getSystemConfig.mockClear();
      requestRetromScanAfterImport();
      // The notifier reads four settings; wait until it has read them all.
      await vi.waitFor(() => expect(mockStorage.getSystemConfig).toHaveBeenCalledTimes(4));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(safeFetchMock).not.toHaveBeenCalled();
    }
  });

  it("never throws when Retrom is down", async () => {
    await configure();
    safeFetchMock.mockRejectedValue(new Error("down"));
    requestRetromScanAfterImport();
    await vi.waitFor(() => expect(safeFetchMock).toHaveBeenCalled());
  });
});

describe("routes", () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { user: { id: string } }).user = { id: "u1" };
    next();
  });
  app.use("/api/settings/retrom", retromRouter);

  it("refuses a manual scan while the integration is disabled", async () => {
    await configure({ enabled: "false" });
    safeFetchMock.mockClear();
    await request(app).post("/api/settings/retrom/scan").expect(409);
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it("saves and returns settings, rejecting bad URLs and unknown keys", async () => {
    await request(app)
      .post("/api/settings/retrom")
      .send({ enabled: true, url: "http://retrom:5101" })
      .expect(200);
    const res = await request(app).get("/api/settings/retrom").expect(200);
    expect(res.body).toMatchObject({ enabled: true, url: "http://retrom:5101" });
    await request(app).post("/api/settings/retrom").send({ url: "ftp://x" }).expect(400);
    await request(app)
      .post("/api/settings/retrom")
      .send({ url: "http://retrom:5101/?x=1" })
      .expect(400);
    await request(app)
      .post("/api/settings/retrom")
      .send({ url: "http://retrom:5101/#frag" })
      .expect(400);
    await request(app).post("/api/settings/retrom").send({ extra: 1 }).expect(400);
  });

  it("tests the typed URL and maps failures to 502", async () => {
    safeFetchMock.mockResolvedValueOnce(grpcResponse("0"));
    await request(app).post("/api/settings/retrom/test").send({ url: "http://a:5101" }).expect(200);
    expect(safeFetchMock.mock.calls[0][0]).toBe("http://a:5101/retrom.ServerService/GetServerInfo");
    // A blank candidate is rejected rather than silently testing the saved URL.
    await request(app).post("/api/settings/retrom/test").send({ url: "  " }).expect(400);
    safeFetchMock.mockRejectedValueOnce(new Error("refused"));
    await request(app).post("/api/settings/retrom/test").send({ url: "http://a:5101" }).expect(502);
  });
});
