import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../ssrf.js", () => ({ safeFetch: vi.fn() }));

import { safeFetch } from "../ssrf.js";
import {
  fetchGogWishlist,
  GogWishlistError,
  isValidGogUsername,
  parseGogWishlistPage,
} from "../gog-wishlist.js";

const page = (products: unknown[], totalPages = 1) =>
  `<script>var x = 1; gogData = ${JSON.stringify({ totalPages, products })};\ngogData.env = "prod"; </script>`;

describe("parseGogWishlistPage", () => {
  it("reads the titles out of the embedded gogData literal", () => {
    const html = page([{ title: "Hades", isGame: true }, { title: 'Brace "}" Yourself' }]);
    expect(parseGogWishlistPage(html)).toEqual({
      totalPages: 1,
      titles: ["Hades", 'Brace "}" Yourself'],
    });
  });

  it("skips entries that are not games", () => {
    expect(parseGogWishlistPage(page([{ title: "Soundtrack", isGame: false }])).titles).toEqual([]);
  });

  it("rejects a product list that holds a non-object", () => {
    expect(() => parseGogWishlistPage(page([null]))).toThrow(/invalid product/);
  });

  it("fails as unreadable when the page has no data", () => {
    expect(() => parseGogWishlistPage("<html></html>")).toThrow(GogWishlistError);
    expect(() => parseGogWishlistPage("gogData = {}")).toThrow(/product list/);
  });
});

describe("fetchGogWishlist", () => {
  beforeEach(() => vi.mocked(safeFetch).mockReset());

  it("rejects a username that is not a plain GOG name", async () => {
    expect(isValidGogUsername("../etc")).toBe(false);
    await expect(fetchGogWishlist("a/b")).rejects.toMatchObject({ code: "invalid_username" });
    expect(safeFetch).not.toHaveBeenCalled();
  });

  it("collects every page and drops duplicates", async () => {
    vi.mocked(safeFetch)
      .mockResolvedValueOnce(new Response(page([{ title: "A" }, { title: "B" }], 2)))
      .mockResolvedValueOnce(new Response(page([{ title: "B" }, { title: "C" }], 2)));
    await expect(fetchGogWishlist("Doezer")).resolves.toEqual(["A", "B", "C"]);
    expect(vi.mocked(safeFetch).mock.calls[1]?.[0]).toContain("page=2");
  });

  it("maps a body that fails mid-read to unavailable", async () => {
    const broken = new Response("x");
    vi.spyOn(broken, "text").mockRejectedValueOnce(new Error("reset"));
    vi.mocked(safeFetch).mockResolvedValueOnce(broken);
    await expect(fetchGogWishlist("Doezer")).rejects.toMatchObject({ code: "unavailable" });
  });

  it("maps a 404 to not_found and other failures to unavailable", async () => {
    vi.mocked(safeFetch).mockResolvedValueOnce(new Response("", { status: 404 }));
    await expect(fetchGogWishlist("nobody")).rejects.toMatchObject({ code: "not_found" });
    vi.mocked(safeFetch).mockResolvedValueOnce(new Response("", { status: 503 }));
    await expect(fetchGogWishlist("nobody")).rejects.toMatchObject({ code: "unavailable" });
    vi.mocked(safeFetch).mockRejectedValueOnce(new Error("dns"));
    await expect(fetchGogWishlist("nobody")).rejects.toMatchObject({ code: "unavailable" });
  });
});
