import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  downloadManual,
  isValidIdentifier,
  ManualNotFoundError,
  ManualTooLargeError,
  pickPdf,
  searchManuals,
  searchWords,
} from "../internet-archive.js";
import { safeFetch } from "../ssrf.js";

vi.mock("../ssrf.js", () => ({ safeFetch: vi.fn() }));

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

describe("internet-archive", () => {
  beforeEach(() => vi.clearAllMocks());

  it("validates identifiers and strips query operators from titles", () => {
    expect(isValidIdentifier("the-witcher_manual.v2")).toBe(true);
    expect(isValidIdentifier("../x")).toBe(false);
    expect(isValidIdentifier("a b")).toBe(false);
    expect(searchWords('Witcher 3: "Wild" Hunt (GOTY) OR *')).toEqual([
      "Witcher",
      "3",
      "Wild",
      "Hunt",
      "GOTY",
      "OR",
    ]);
  });

  it("searches by title words only and keeps valid identifiers", async () => {
    vi.mocked(safeFetch).mockResolvedValue(
      json({
        response: {
          docs: [
            { identifier: "witcher-manual", title: "The Witcher manual" },
            { identifier: "bad id", title: "skip me" },
            { identifier: "no-title" },
          ],
        },
      })
    );
    const results = await searchManuals("The Witcher");
    expect(results.map((r) => r.identifier)).toEqual(["witcher-manual", "no-title"]);
    expect(results[1]?.title).toBe("no-title");
    const url = String(vi.mocked(safeFetch).mock.calls[0]?.[0]);
    expect(url.startsWith("https://archive.org/advancedsearch.php?")).toBe(true);
    expect(decodeURIComponent(url.replaceAll("+", " "))).toContain('title:("The" AND "Witcher")');
  });

  it("does not call the network for an empty title and fails on a bad status", async () => {
    expect(await searchManuals("!!!")).toEqual([]);
    expect(safeFetch).not.toHaveBeenCalled();
    vi.mocked(safeFetch).mockResolvedValue(json({}, 500));
    await expect(searchManuals("Doom")).rejects.toThrow("status 500");
  });

  it("prefers a text PDF within the size limit", () => {
    const files = [
      { name: "scan.pdf", format: "Image Container PDF", size: "1000" },
      { name: "huge.pdf", format: "Text PDF", size: "999999999" },
      { name: "manual.pdf", format: "Text PDF", size: "2000" },
      { name: "dir/inner.pdf", format: "Text PDF", size: "10" },
      { name: "cover.jpg", format: "JPEG", size: "5" },
    ];
    expect(pickPdf(files, 40_000_000)).toBe("manual.pdf");
    expect(pickPdf([{ name: "a.jpg" }], 40_000_000)).toBeNull();
  });

  it("downloads the picked PDF with the item's title", async () => {
    vi.mocked(safeFetch)
      .mockResolvedValueOnce(
        json({
          metadata: { title: "Doom manual" },
          files: [{ name: "doom manual.pdf", size: "9" }],
        })
      )
      .mockResolvedValueOnce(new Response("%PDF-bytes", { status: 200 }));
    const { buffer, title } = await downloadManual("doom-manual", 1000);
    expect(buffer.toString()).toBe("%PDF-bytes");
    expect(title).toBe("Doom manual");
    expect(String(vi.mocked(safeFetch).mock.calls[1]?.[0])).toBe(
      "https://archive.org/download/doom-manual/doom%20manual.pdf"
    );
    // archive.org answers downloads with a redirect to a storage host on another origin.
    for (const call of vi.mocked(safeFetch).mock.calls) {
      expect(call[1]).not.toHaveProperty("requireHttps");
      // Public network only, and no plaintext hop, but cross-origin redirects stay allowed.
      expect(call[1]).toMatchObject({ allowPrivate: false, httpsOnly: true });
    }
  });

  it("refuses downloads above the limit, declared or streamed", async () => {
    const meta = json({ files: [{ name: "m.pdf" }] });
    vi.mocked(safeFetch)
      .mockResolvedValueOnce(meta)
      .mockResolvedValueOnce(
        new Response("x", { status: 200, headers: { "content-length": "5000" } })
      );
    await expect(downloadManual("big", 1000)).rejects.toBeInstanceOf(ManualTooLargeError);

    vi.mocked(safeFetch)
      .mockResolvedValueOnce(json({ files: [{ name: "m.pdf" }] }))
      .mockResolvedValueOnce(new Response("y".repeat(2000), { status: 200 }));
    await expect(downloadManual("big2", 1000)).rejects.toBeInstanceOf(ManualTooLargeError);
  });

  it("reports an item whose PDFs are all above the limit as too large, not as missing", async () => {
    vi.mocked(safeFetch).mockResolvedValue(
      json({
        files: [
          { name: "m.pdf", size: "5000" },
          { name: "n.pdf", size: "6000" },
        ],
      })
    );
    await expect(downloadManual("huge", 1000)).rejects.toBeInstanceOf(ManualTooLargeError);
    // A smaller PDF in the same item is still picked.
    expect(
      pickPdf(
        [
          { name: "m.pdf", size: "5000" },
          { name: "n.pdf", size: "100" },
        ],
        1000
      )
    ).toBe("n.pdf");
  });

  it("reports items without a PDF or with a bad identifier as not found", async () => {
    vi.mocked(safeFetch).mockResolvedValue(json({ files: [{ name: "a.txt" }] }));
    await expect(downloadManual("none", 1000)).rejects.toBeInstanceOf(ManualNotFoundError);
    await expect(downloadManual("../bad", 1000)).rejects.toBeInstanceOf(ManualNotFoundError);
  });
});
