import { storage } from "./storage.js";
import { logger } from "./logger.js";
import { safeFetch } from "./ssrf.js";
import { readBoundedBytes, ResponseTooLargeError } from "./bounded-body.js";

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
  syncOwned: "retrom.syncOwned",
} as const;

export interface RetromSettings {
  enabled: boolean;
  url: string;
  /** Ask Retrom to update its library after an import. */
  scanAfterImport: boolean;
  /** Every 6 hours, mark wanted games that Retrom already has as owned. */
  syncOwned: boolean;
}

/** Drops trailing slashes without a regex (a user-supplied run of slashes backtracks badly). */
export function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end--;
  return value.slice(0, end);
}

export class RetromError extends Error {}

export async function readRetromSettings(): Promise<RetromSettings> {
  const [enabled, url, scanAfterImport, syncOwned] = await Promise.all([
    storage.getSystemConfig(RETROM_CONFIG_KEYS.enabled),
    storage.getSystemConfig(RETROM_CONFIG_KEYS.url),
    storage.getSystemConfig(RETROM_CONFIG_KEYS.scanAfterImport),
    storage.getSystemConfig(RETROM_CONFIG_KEYS.syncOwned),
  ]);
  return {
    enabled: enabled === "true",
    url: stripTrailingSlashes(url ?? ""),
    scanAfterImport: scanAfterImport !== "false",
    syncOwned: syncOwned === "true",
  };
}

export interface RetromSettingsUpdate {
  enabled?: boolean | undefined;
  url?: string | undefined;
  scanAfterImport?: boolean | undefined;
  syncOwned?: boolean | undefined;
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
  if (update.syncOwned !== undefined)
    entries.push({ key: RETROM_CONFIG_KEYS.syncOwned, value: String(update.syncOwned) });
  if (update.url !== undefined)
    entries.push({ key: RETROM_CONFIG_KEYS.url, value: stripTrailingSlashes(update.url.trim()) });
  if (entries.length > 0) await storage.setSystemConfigBatch(entries);
}

// A Retrom host that does not answer must not hold a request or a detached task for long.
const RPC_TIMEOUT_MS = 10_000;
const GRPC_TRAILER_FLAG = 0x80;
// One gRPC-web frame: flag byte + 4-byte big-endian length + payload. An empty message is 5 zeros.
const EMPTY_MESSAGE = new Uint8Array(0);
// The whole library with metadata comes back in one message, so listing it gets longer.
const LIST_TIMEOUT_MS = 60_000;
// A whole library with metadata is a few MB; anything past this is not a Retrom answer.
const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;

function grpcWebFrame(message: Uint8Array): Uint8Array<ArrayBuffer> {
  const frame = new Uint8Array(new ArrayBuffer(5 + message.length));
  new DataView(frame.buffer).setUint32(1, message.length);
  frame.set(message, 5);
  return frame;
}

/** Payloads of the data frames (flag 0) of a gRPC-web response body. */
export function grpcWebMessages(body: Uint8Array): Uint8Array[] {
  const messages: Uint8Array[] = [];
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  let offset = 0;
  while (offset + 5 <= body.length) {
    const flag = body[offset] ?? 0;
    const end = offset + 5 + view.getUint32(offset + 1);
    if (end > body.length) break;
    if (!(flag & GRPC_TRAILER_FLAG)) messages.push(body.subarray(offset + 5, end));
    offset = end;
  }
  // Bytes that do not make up a whole frame mean the answer was cut off.
  if (offset !== body.length) throw new RetromError("Retrom sent an incomplete answer");
  return messages;
}

function readVarint(bytes: Uint8Array, start: number): { value: number; next: number } | null {
  let value = 0;
  let scale = 1;
  for (let i = start; i < bytes.length && i < start + 10; i++) {
    const byte = bytes[i] ?? 0;
    value += (byte & 0x7f) * scale;
    if (!(byte & 0x80)) return { value, next: i + 1 };
    scale *= 128;
  }
  return null;
}

type FieldHandler = (field: number, value: number | Uint8Array) => void;

/** Reads one field value of the given wire type; returns the next offset, or null if unreadable. */
function readFieldValue(
  bytes: Uint8Array,
  offset: number,
  wire: number,
  field: number,
  fn: FieldHandler
): number | null {
  if (wire === 0) {
    const v = readVarint(bytes, offset);
    if (!v) return null;
    fn(field, v.value);
    return v.next;
  }
  if (wire === 2) {
    const len = readVarint(bytes, offset);
    if (!len || len.next + len.value > bytes.length) return null;
    fn(field, bytes.subarray(len.next, len.next + len.value));
    return len.next + len.value;
  }
  if (wire === 1 || wire === 5) {
    const next = offset + (wire === 1 ? 8 : 4);
    return next > bytes.length ? null : next;
  }
  return null;
}

/** Calls `fn` for each field of a protobuf message: varints by value, the rest as bytes. */
function forEachField(bytes: Uint8Array, fn: FieldHandler): boolean {
  let offset = 0;
  while (offset < bytes.length) {
    const tag = readVarint(bytes, offset);
    if (!tag) return false;
    const next = readFieldValue(bytes, tag.next, tag.value % 8, Math.floor(tag.value / 8), fn);
    if (next === null) return false;
    offset = next;
  }
  return true;
}

/**
 * IGDB ids of the games in a `GetGamesResponse` (`metadata` is field 2, `GameMetadata.igdb_id`
 * field 7). Games Retrom could not match to IGDB carry no id and are left out.
 */
export function parseRetromIgdbIds(responses: Uint8Array[]): Set<number> {
  const ids = new Set<number>();
  let readable = true;
  for (const message of responses) {
    const outerOk = forEachField(message, (field, value) => {
      if (field !== 2 || typeof value === "number") return;
      const innerOk = forEachField(value, (inner, id) => {
        if (inner === 7 && typeof id === "number" && id > 0) ids.add(id);
      });
      if (!innerOk) readable = false;
    });
    if (!outerOk) readable = false;
  }
  // A half-read list would pass for a complete one, so it is refused.
  if (!readable) throw new RetromError("Retrom sent a game list Questarr cannot read");
  return ids;
}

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

async function callRpc(
  settings: Pick<RetromSettings, "url">,
  service: string,
  method: string,
  message: Uint8Array = EMPTY_MESSAGE,
  timeoutMs = RPC_TIMEOUT_MS
): Promise<Uint8Array[]> {
  if (!settings.url) throw new RetromError("Retrom URL is required");
  let response: Response;
  try {
    response = await safeFetch(`${settings.url}/retrom.${service}/${method}`, {
      method: "POST",
      allowPrivate: true,
      redirect: "error",
      timeoutMs,
      headers: {
        "Content-Type": "application/grpc-web+proto",
        Accept: "application/grpc-web+proto",
        "X-Grpc-Web": "1",
      },
      body: grpcWebFrame(message),
    });
  } catch (error) {
    throw new RetromError(
      `Could not reach Retrom: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (!response.ok) throw new RetromError(`Retrom answered HTTP ${response.status}`);
  // A trailers-only response carries the status in the headers, otherwise in the last frame.
  let status = response.headers.get("grpc-status");
  let detailText = response.headers.get("grpc-message");
  let body: Uint8Array;
  try {
    body = await readBoundedBytes(response, MAX_RESPONSE_BYTES);
  } catch (error) {
    if (error instanceof ResponseTooLargeError)
      throw new RetromError("Retrom's answer is too large");
    throw new RetromError(
      `Could not read Retrom's answer: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (status === null) {
    const trailers = parseGrpcWebTrailers(body);
    status = trailers.get("grpc-status") ?? null;
    detailText = trailers.get("grpc-message") ?? null;
  }
  if (status === null) throw new RetromError("This does not look like a Retrom gRPC endpoint");
  if (status !== "0") {
    const detail = detailText ? `: ${detailText}` : "";
    throw new RetromError(`Retrom refused the call (gRPC status ${status}${detail})`);
  }
  return grpcWebMessages(body);
}

export const retromClient = {
  /** Cheap read-only call, used by the settings page to check the URL. */
  async testConnection(settings: Pick<RetromSettings, "url">): Promise<void> {
    await callRpc(settings, "ServerService", "GetServerInfo");
  },

  /** Starts Retrom's library update job (it scans the library root and imports new games). */
  async updateLibrary(settings: Pick<RetromSettings, "url">): Promise<void> {
    await callRpc(settings, "LibraryService", "UpdateLibrary");
  },

  /** IGDB ids of every game Retrom has matched (`GetGames` with `with_metadata` set). */
  async listIgdbIds(settings: Pick<RetromSettings, "url">): Promise<Set<number>> {
    // GetGamesRequest { optional bool with_metadata = 3 } -> tag 0x18, value 1.
    const request = new Uint8Array([0x18, 0x01]);
    const messages = await callRpc(settings, "GameService", "GetGames", request, LIST_TIMEOUT_MS);
    return parseRetromIgdbIds(messages);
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
