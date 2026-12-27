import { safeFetch } from "./ssrf.js";

// Every request starts at this HTTPS origin and carries no credentials. requireHttps is left off on
// purpose: it would refuse the cross-origin redirect to the archive.org storage host that downloads
// answer with, while safeFetch still validates every hop against SSRF.
const IA_ORIGIN = "https://archive.org";
const REQUEST_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;

export interface ManualSearchResult {
  identifier: string;
  title: string;
  /** The item's page on archive.org, for the user to check before importing. */
  pageUrl: string;
}

/** Internet Archive item identifiers: letters, digits, dot, dash and underscore. */
export function isValidIdentifier(identifier: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(identifier);
}

/** Turns a game title into the words of a search query, dropping punctuation and operators. */
export function searchWords(title: string): string[] {
  return (title.match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 6);
}

// archive.org is a public host: never let a redirect reach a private address, and never accept a
// plaintext hop. requireHttps is not used because it also refuses the storage-host redirect.
const IA_FETCH_OPTIONS = { allowPrivate: false, httpsOnly: true } as const;

/**
 * Looks for manuals of a game on the Internet Archive. Only the game title leaves the server.
 * Results are user uploads, so the caller shows them in a list to pick from.
 */
export async function searchManuals(title: string, limit = 10): Promise<ManualSearchResult[]> {
  const words = searchWords(title);
  if (words.length === 0) return [];
  // Each word is quoted so that a title such as "Not A Hero" is not read as query operators.
  const quotedWords = words.map((w) => `"${w}"`).join(" AND ");
  const query = `title:(${quotedWords}) AND title:(manual OR manuals) AND mediatype:texts`;
  const params = new URLSearchParams({ q: query, output: "json", rows: String(limit) });
  params.append("fl[]", "identifier");
  params.append("fl[]", "title");
  const res = await safeFetch(`${IA_ORIGIN}/advancedsearch.php?${params.toString()}`, {
    headers: { Accept: "application/json" },
    timeoutMs: REQUEST_TIMEOUT_MS,
    ...IA_FETCH_OPTIONS,
  });
  if (!res.ok) throw new Error(`Internet Archive search failed with status ${res.status}`);
  const body = (await res.json()) as {
    response?: { docs?: Array<{ identifier?: unknown; title?: unknown }> };
  };
  const results: ManualSearchResult[] = [];
  for (const doc of body.response?.docs ?? []) {
    if (typeof doc.identifier !== "string" || !isValidIdentifier(doc.identifier)) continue;
    const docTitle = typeof doc.title === "string" ? doc.title : doc.identifier;
    results.push({
      identifier: doc.identifier,
      title: docTitle.slice(0, 200),
      pageUrl: `${IA_ORIGIN}/details/${doc.identifier}`,
    });
  }
  return results;
}

interface ItemFile {
  name?: unknown;
  format?: unknown;
  size?: unknown;
}

function pdfCandidates(files: ItemFile[]) {
  return files
    .filter((f): f is ItemFile & { name: string } => typeof f.name === "string")
    .filter((f) => f.name.toLowerCase().endsWith(".pdf") && !f.name.includes("/"))
    .map((f) => ({ name: f.name, format: String(f.format ?? ""), size: Number(f.size) || 0 }));
}

/** Picks the PDF to import from an item's file list: a text PDF if there is one, within the limit. */
export function pickPdf(files: ItemFile[], maxBytes: number): string | null {
  const candidates = pdfCandidates(files).filter((f) => f.size === 0 || f.size <= maxBytes);
  const preferred = candidates.find((f) => f.format === "Text PDF") ?? candidates[0];
  return preferred?.name ?? null;
}

/** True when the item has PDFs but every one of them is above the limit. */
export function onlyOversizedPdfs(files: ItemFile[], maxBytes: number): boolean {
  const candidates = pdfCandidates(files);
  return candidates.length > 0 && candidates.every((f) => f.size > maxBytes);
}

export class ManualTooLargeError extends Error {}
export class ManualNotFoundError extends Error {}

/** Downloads the PDF of an Internet Archive item, refusing anything above maxBytes. */
export async function downloadManual(
  identifier: string,
  maxBytes: number
): Promise<{ buffer: Buffer; title: string }> {
  if (!isValidIdentifier(identifier)) throw new ManualNotFoundError("Invalid identifier");
  const metaRes = await safeFetch(`${IA_ORIGIN}/metadata/${identifier}`, {
    headers: { Accept: "application/json" },
    timeoutMs: REQUEST_TIMEOUT_MS,
    ...IA_FETCH_OPTIONS,
  });
  if (!metaRes.ok) throw new ManualNotFoundError(`Metadata request failed (${metaRes.status})`);
  const meta = (await metaRes.json()) as {
    files?: ItemFile[];
    metadata?: { title?: unknown };
  };
  const fileName = pickPdf(meta.files ?? [], maxBytes);
  if (!fileName) {
    if (onlyOversizedPdfs(meta.files ?? [], maxBytes))
      throw new ManualTooLargeError("The manual is too large");
    throw new ManualNotFoundError("This item has no usable PDF");
  }
  const title = typeof meta.metadata?.title === "string" ? meta.metadata.title : identifier;

  const res = await safeFetch(
    `${IA_ORIGIN}/download/${identifier}/${encodeURIComponent(fileName)}`,
    {
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
      ...IA_FETCH_OPTIONS,
    }
  );
  if (!res.ok || !res.body) throw new ManualNotFoundError(`Download failed (${res.status})`);
  const declared = Number(res.headers.get("content-length"));
  if (declared > maxBytes) {
    await res.body.cancel();
    throw new ManualTooLargeError("The manual is too large");
  }
  const chunks: Buffer[] = [];
  let total = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      throw new ManualTooLargeError("The manual is too large");
    }
    chunks.push(Buffer.from(value));
  }
  return { buffer: Buffer.concat(chunks), title: title.slice(0, 200) };
}
