import { describe, expect, it } from "vitest";
import {
  canFetchHosterLinks,
  capDay,
  findHosterCap,
  fitsHosterCap,
  getHosterCaps,
  normalizeHosterName,
} from "../downloader-types";

const GB = 1024 ** 3;

describe("normalizeHosterName", () => {
  it("reduces a pasted URL or domain to a bare lowercase host", () => {
    expect(normalizeHosterName(" https://www.RapidGator.net/file/1 ")).toBe("rapidgator.net");
    expect(normalizeHosterName("1fichier.com.")).toBe("1fichier.com");
    expect(normalizeHosterName("mega.nz")).toBe("mega.nz");
  });

  it("drops ports and credentials so the key matches URL.hostname", () => {
    expect(normalizeHosterName("https://rapidgator.net:443/file")).toBe("rapidgator.net");
    expect(normalizeHosterName("rapidgator.net:8080")).toBe("rapidgator.net");
    expect(normalizeHosterName("https://user:pw@www.1fichier.com:99/x")).toBe("1fichier.com");
  });

  it("keeps the host of a long pasted URL", () => {
    const url = "https://www.rapidgator.net/file/" + "a".repeat(2000) + "?x=" + "b".repeat(2000);
    expect(normalizeHosterName(url)).toBe("rapidgator.net");
  });

  it("handles hostile input in linear time", () => {
    const started = Date.now();
    expect(normalizeHosterName("rapidgator.net" + ".".repeat(200_000) + "x")).toBe("");
    expect(normalizeHosterName("a" + ".".repeat(260) + "x")).toBe("");
    expect(Date.now() - started).toBeLessThan(200);
  });
});

describe("getHosterCaps", () => {
  it("reads gigabytes per day per hoster and ignores invalid entries", () => {
    const caps = getHosterCaps(
      JSON.stringify({
        hosterCaps: { "www.Rapidgator.net": 20, "1fichier.com": 0.5, bad: "x", neg: -1, zero: 0 },
      })
    );
    expect(caps).toEqual([
      { host: "rapidgator.net", bytesPerDay: 20 * GB },
      { host: "1fichier.com", bytesPerDay: 0.5 * GB },
    ]);
  });

  it("returns nothing for missing, malformed or odd settings", () => {
    expect(getHosterCaps(null)).toEqual([]);
    expect(getHosterCaps("{nope")).toEqual([]);
    expect(getHosterCaps("[]")).toEqual([]);
    expect(getHosterCaps(JSON.stringify({ hosterCaps: [1, 2] }))).toEqual([]);
    expect(getHosterCaps(JSON.stringify({ fetchMode: "local" }))).toEqual([]);
  });
});

describe("findHosterCap and fitsHosterCap", () => {
  const caps = getHosterCaps(JSON.stringify({ hosterCaps: { "rapidgator.net": 1 } }));

  it("matches the domain and its subdomains only", () => {
    expect(findHosterCap(caps, "rapidgator.net")?.host).toBe("rapidgator.net");
    expect(findHosterCap(caps, "www.rapidgator.net")?.host).toBe("rapidgator.net");
    expect(findHosterCap(caps, "notrapidgator.net")).toBeUndefined();
    expect(findHosterCap(caps, "1fichier.com")).toBeUndefined();
  });

  it("lets a part through while it fits, and the first part of a day always", () => {
    const [cap] = caps;
    expect(fitsHosterCap(cap!, 0.5 * GB, 0.4 * GB)).toBe(true);
    expect(fitsHosterCap(cap!, 0.5 * GB, 0.6 * GB)).toBe(false);
    expect(fitsHosterCap(cap!, 1 * GB, 1)).toBe(false);
    expect(fitsHosterCap(cap!, 0, 3 * GB)).toBe(true);
  });
});

describe("capDay", () => {
  it("is the UTC date", () => {
    expect(capDay(new Date("2026-12-10T23:59:59Z"))).toBe("2026-12-10");
    expect(capDay(new Date("2026-12-11T00:00:00Z"))).toBe("2026-12-11");
  });
});

describe("canFetchHosterLinks", () => {
  it("includes AllDebrid", () => {
    expect(canFetchHosterLinks({ type: "alldebrid" })).toBe(true);
    expect(canFetchHosterLinks({ type: "qbittorrent" })).toBe(false);
  });
});
