import { storage } from "./storage.js";
import { logger } from "./logger.js";
import { safeFetch } from "./ssrf.js";

/**
 * Retrom (https://github.com/JMBeresford/retrom) library target. Retrom watches a library root
 * with one folder per platform, which the regular import layout already produces, so the
 * integration only has to ask Retrom to update its library once files have been placed.
 *
 * Retrom exposes a gRPC API (`packages/codegen/protos`) that also speaks gRPC-web over plain HTTP.
 * The calls used here have empty request messages, so no protobuf runtime is needed. Retrom has
 * no authentication of its own: the server is expected to sit on a trusted network.
 */

export const RETROM_CONFIG_KEYS = {
  enabled: "retrom.enabled",
  url: "retrom.url",
  scanAfterImport: "retrom.scanAfterImport",
} as const;

export interface RetromSettings {
  enabled: boolean;
  url: string;
  /** Ask Retrom to update its library after an import. */
  scanAfterImport: boolean;
}

/** Drops trailing slashes without a regex (a user-supplied run of slashes backtracks badly). */
export function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end--;
  return value.slice(0, end);
}

export class RetromError extends Error {}

export async function readRetromSettings(): Promise<RetromSettings> {
  const [enabled, url, scanAfterImport] = await Promise.all([
    storage.getSystemConfig(RETROM_CONFIG_KEYS.enabled),
    storage.getSystemConfig(RETROM_CONFIG_KEYS.url),
    storage.getSystemConfig(RETROM_CONFIG_KEYS.scanAfterImport),
  ]);
  return {
    enabled: enabled === "true",
    url: stripTrailingSlashes(url ?? ""),
    scanAfterImport: scanAfterImport !== "false",
  };
}

export interface RetromSettingsUpdate {
  enabled?: boolean | undefined;
  url?: string | undefined;
  scanAfterImport?: boolean | undefined;
}

export async function writeRetromSettings(update: RetromSettingsUpdate): Promise<void> {
  const entries: { key: string; value: string }[] = [];
  if (update.enabled !== undefined)
    entries.push({ key: RETROM_CONFIG_KEYS.enabled, value: String(update.enabled) });
  if (update.scanAfterImport !== undefined)
    entries.push({
      key: RETROM_CONFIG_KEYS.scanAfterImport,
      value: String(update.scanAfterImport),
    });
  if (update.url !== undefined)
    entries.push({ key: RETROM_CONFIG_KEYS.url, value: stripTrailingSlashes(update.url.trim()) });
  if (entries.length > 0) await storage.setSystemConfigBatch(entries);
}

// A Retrom host that does not answer must not hold a request or a detached task for long.
const RPC_TIMEOUT_MS = 10_000;
const GRPC_TRAILER_FLAG = 0x80;
// One gRPC-web frame: flag byte + 4-byte big-endian length + payload. An empty message is 5 zeros.
const EMPTY_MESSAGE_FRAME = new Uint8Array(5);

/** Reads grpc-status / grpc-message from the trailer frame of a gRPC-web response body. */
export function parseGrpcWebTrailers(body: Uint8Array): Map<string, string> {
  const trailers = new Map<string, string>();
  let offset = 0;
  while (offset + 5 <= body.length) {
    const flag = body[offset] ?? 0;
    const length =
      (body[offset + 1] ?? 0) * 2 ** 24 +
      ((body[offset + 2] ?? 0) << 16) +
      ((body[offset + 3] ?? 0) << 8) +
      (body[offset + 4] ?? 0);
    const end = offset + 5 + length;
    if (end > body.length) break;
    if (flag & GRPC_TRAILER_FLAG) {
      const text = new TextDecoder().decode(body.subarray(offset + 5, end));
      for (const line of text.split(/\r?\n/)) {
        const separator = line.indexOf(":");
        if (separator > 0) {
          trailers.set(
            line.slice(0, separator).trim().toLowerCase(),
            line.slice(separator + 1).trim()
          );
        }
      }
    }
    offset = end;
  }
  return trailers;
}

async function callEmptyRpc(
  settings: Pick<RetromSettings, "url">,
  service: string,
  method: string
): Promise<void> {
  if (!settings.url) throw new RetromError("Retrom URL is required");
  let response: Response;
  try {
    response = await safeFetch(`${settings.url}/retrom.${service}/${method}`, {
      method: "POST",
      allowPrivate: true,
      redirect: "error",
      timeoutMs: RPC_TIMEOUT_MS,
      headers: {
        "Content-Type": "application/grpc-web+proto",
        Accept: "application/grpc-web+proto",
        "X-Grpc-Web": "1",
      },
      body: EMPTY_MESSAGE_FRAME,
    });
  } catch (error) {
    throw new RetromError(
      `Could not reach Retrom: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (!response.ok) throw new RetromError(`Retrom answered HTTP ${response.status}`);
  // A trailers-only response carries the status in the headers, otherwise in the last frame.
  let status = response.headers.get("grpc-status");
  let message = response.headers.get("grpc-message");
  if (status === null) {
    const trailers = parseGrpcWebTrailers(new Uint8Array(await response.arrayBuffer()));
    status = trailers.get("grpc-status") ?? null;
    message = trailers.get("grpc-message") ?? null;
  }
  if (status === null) throw new RetromError("This does not look like a Retrom gRPC endpoint");
  if (status !== "0") {
    const detail = message ? `: ${message}` : "";
    throw new RetromError(`Retrom refused the call (gRPC status ${status}${detail})`);
  }
}

export const retromClient = {
  /** Cheap read-only call, used by the settings page to check the URL. */
  async testConnection(settings: Pick<RetromSettings, "url">): Promise<void> {
    await callEmptyRpc(settings, "ServerService", "GetServerInfo");
  },

  /** Starts Retrom's library update job (it scans the library root and imports new games). */
  async updateLibrary(settings: Pick<RetromSettings, "url">): Promise<void> {
    await callEmptyRpc(settings, "LibraryService", "UpdateLibrary");
  },
};

/** Detached, like the RomM scan: a Retrom outage must never fail an import. */
export function requestRetromScanAfterImport(): void {
  void (async () => {
    try {
      const settings = await readRetromSettings();
      if (!settings.enabled || !settings.scanAfterImport || !settings.url) return;
      await retromClient.updateLibrary(settings);
      logger.info("Asked Retrom to update its library after an import");
    } catch (error) {
      logger.warn({ error }, "Could not ask Retrom to update its library after an import");
    }
  })();
}
