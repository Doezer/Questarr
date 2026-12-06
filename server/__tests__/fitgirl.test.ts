import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ safeFetch: vi.fn() }));
vi.mock("../ssrf.js", () => ({ safeFetch: mocks.safeFetch }));

import { clearFitGirlCache, searchFitGirl, titleMatchesQuery } from "../fitgirl.js";
import { extractMagnetLink } from "../magnet.js";

const MAGNET = "magnet:?xt=urn:btih:6E2118E42A50A6C07E841675BB3B4BE913969EE5&dn=Hades";

const post = (title: string, body: string) => `<item>
  <title>${title}</title>
  <link>https://fitgirl-repacks.site/${title.toLowerCase().replaceAll(" ", "-")}/</link>
  <pubDate>Sun, 06 Dec 2026 00:00:00 +0000</pubDate>
  <guid isPermaLink="false">https://fitgirl-repacks.site/?p=${title.length}</guid>
  <content:encoded><![CDATA[${body}]]></content:encoded>
</item>`;

const feed = (...items: string[]) =>
  `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>x</title>${items.join("")}</channel></rss>`;

const reply = (xml: string) =>
  mocks.safeFetch.mockResolvedValue({ ok: true, text: async () => xml });

describe("extractMagnetLink", () => {
  it("decodes the entities a feed uses for &", () => {
    const html = `<a href="magnet:?xt=urn:btih:ABC123&#038;dn=Game+Name">magnet</a>`;
    expect(extractMagnetLink({ "content:encoded": html })).toBe(
      "magnet:?xt=urn:btih:ABC123&dn=Game+Name"
    );
  });

  it("returns null without a magnet", () => {
    expect(extractMagnetLink({ description: "<p>no link</p>" })).toBeNull();
  });
});

describe("titleMatchesQuery", () => {
  it("needs every query word, ignoring case and punctuation", () => {
    expect(titleMatchesQuery("Hades II – v1.0", "hades ii")).toBe(true);
    expect(titleMatchesQuery("God of War III Remastered", "hades")).toBe(false);
    expect(titleMatchesQuery("Warhammer 40,000: Space Marine", "war")).toBe(false);
    expect(titleMatchesQuery("大神 Okami", "大神")).toBe(true);
    expect(titleMatchesQuery("Hades", "Hades 大神")).toBe(false);
    expect(titleMatchesQuery("Dishonored: Death of the Outsider", "death of outsider")).toBe(true);
  });
});

describe("searchFitGirl", () => {
  beforeEach(() => {
    mocks.safeFetch.mockReset();
    clearFitGirlCache();
  });

  it("returns matching repacks as torrent results and drops digests", async () => {
    reply(
      feed(
        post("Hades", `<p>Repack Size: 6.1 GB</p><a href="${MAGNET}">magnet</a>`),
        post("Updates Digest for December 5, 2026", `<a href="${MAGNET}">m</a>`),
        post("God of War III Remastered", `<a href="${MAGNET}">m</a>`)
      )
    );
    const items = await searchFitGirl("hades");
    expect(items).toHaveLength(1);
    expect(items?.[0]).toMatchObject({
      title: "Hades [FitGirl Repack]",
      link: MAGNET,
      downloadType: "torrent",
      indexerName: "FitGirl Repacks",
      size: Math.round(6.1 * 1024 ** 3),
    });
  });

  it("reads sizes written with an approximation marker", async () => {
    reply(feed(post("Hades", `<p>Repack Size: from ~20.6 GB</p><a href="${MAGNET}">m</a>`)));
    const items = await searchFitGirl("hades");
    expect(items?.[0]?.size).toBe(Math.round(20.6 * 1024 ** 3));
  });

  it("shares one request between overlapping searches", async () => {
    reply(feed(post("Hades", `<a href="${MAGNET}">m</a>`)));
    const [a, b] = await Promise.all([searchFitGirl("hades"), searchFitGirl("hades")]);
    expect(a).toEqual(b);
    expect(mocks.safeFetch).toHaveBeenCalledTimes(1);
  });

  it("skips a post without a magnet", async () => {
    reply(feed(post("Hades", "<p>no mirrors yet</p>")));
    expect(await searchFitGirl("hades")).toEqual([]);
  });

  it("caches an answer and remembers a failure briefly", async () => {
    reply(feed(post("Hades", `<a href="${MAGNET}">m</a>`)));
    await searchFitGirl("hades");
    await searchFitGirl("Hades ");
    expect(mocks.safeFetch).toHaveBeenCalledTimes(1);

    mocks.safeFetch.mockRejectedValue(new Error("boom"));
    expect(await searchFitGirl("celeste")).toBeNull();
    expect(await searchFitGirl("celeste")).toBeNull();
    expect(mocks.safeFetch).toHaveBeenCalledTimes(2);
  });
});
