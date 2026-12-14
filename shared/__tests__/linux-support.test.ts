import { describe, expect, it } from "vitest";
import { getLinuxSupport, matchesLinuxFilter } from "../linux-support";

describe("getLinuxSupport", () => {
  it("is native when IGDB lists Linux or SteamOS", () => {
    expect(getLinuxSupport(["PC (Microsoft Windows)", "Linux"])).toBe("native");
    expect(getLinuxSupport(["steamos"])).toBe("native");
  });

  it("is unknown without platform data, not incompatible", () => {
    expect(getLinuxSupport(null)).toBe("unknown");
    expect(getLinuxSupport(undefined)).toBe("unknown");
    expect(getLinuxSupport([])).toBe("unknown");
  });

  it("is no when platforms are known and none is Linux", () => {
    expect(getLinuxSupport(["PC (Microsoft Windows)", "Mac"])).toBe("no");
  });
});

describe("matchesLinuxFilter", () => {
  const windowsOnly = ["PC (Microsoft Windows)"];
  it("keeps everything with the all mode", () => {
    expect(matchesLinuxFilter(windowsOnly, "all")).toBe(true);
  });
  it("native mode keeps only Linux titles", () => {
    expect(matchesLinuxFilter(["Linux"], "native")).toBe(true);
    expect(matchesLinuxFilter(null, "native")).toBe(false);
    expect(matchesLinuxFilter(windowsOnly, "native")).toBe(false);
  });
  it("native-or-unknown mode only drops known non-Linux titles", () => {
    expect(matchesLinuxFilter(["Linux"], "native-or-unknown")).toBe(true);
    expect(matchesLinuxFilter(null, "native-or-unknown")).toBe(true);
    expect(matchesLinuxFilter(windowsOnly, "native-or-unknown")).toBe(false);
  });
});
