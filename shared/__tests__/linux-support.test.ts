import { describe, expect, it } from "vitest";
import {
  getLinuxBadges,
  getLinuxSupport,
  hasCompatData,
  isProtonPlayable,
  matchesLinuxFilter,
  shouldSkipForLinux,
} from "../linux-support";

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
    expect(matchesLinuxFilter({ platforms: windowsOnly }, "all")).toBe(true);
  });
  it("native mode keeps only Linux titles", () => {
    expect(matchesLinuxFilter({ platforms: ["Linux"] }, "native")).toBe(true);
    expect(matchesLinuxFilter({ platforms: null }, "native")).toBe(false);
    expect(matchesLinuxFilter({ platforms: windowsOnly }, "native")).toBe(false);
  });
  it("native-or-unknown mode only drops known non-Linux titles", () => {
    expect(matchesLinuxFilter({ platforms: ["Linux"] }, "native-or-unknown")).toBe(true);
    expect(matchesLinuxFilter({ platforms: null }, "native-or-unknown")).toBe(true);
    expect(matchesLinuxFilter({ platforms: windowsOnly }, "native-or-unknown")).toBe(false);
  });
});

describe("Proton and Steam Deck data", () => {
  it("treats Platinum, Gold, Deck Verified and Deck Playable as Proton-playable", () => {
    expect(isProtonPlayable({ protonTier: "platinum" })).toBe(true);
    expect(isProtonPlayable({ protonTier: "gold" })).toBe(true);
    expect(isProtonPlayable({ deckStatus: "verified" })).toBe(true);
    expect(isProtonPlayable({ deckStatus: "playable" })).toBe(true);
    expect(isProtonPlayable({ protonTier: "silver", deckStatus: "unsupported" })).toBe(false);
    expect(isProtonPlayable({})).toBe(false);
  });

  it("native-or-proton keeps native, Proton-playable and truly unknown games", () => {
    const mode = "native-or-proton";
    expect(matchesLinuxFilter({ platforms: ["Linux"] }, mode)).toBe(true);
    expect(
      matchesLinuxFilter({ platforms: ["PC (Microsoft Windows)"], protonTier: "gold" }, mode)
    ).toBe(true);
    expect(
      matchesLinuxFilter({ platforms: ["PC (Microsoft Windows)"], protonTier: "borked" }, mode)
    ).toBe(false);
    expect(matchesLinuxFilter({ platforms: ["PC (Microsoft Windows)"] }, mode)).toBe(false);
    expect(matchesLinuxFilter({ platforms: null }, mode)).toBe(true);
    expect(matchesLinuxFilter({ platforms: null, protonTier: "borked" }, mode)).toBe(false);
  });

  it("treats Proton pending and Deck unknown as no information", () => {
    const placeholder = { platforms: null, protonTier: "pending", deckStatus: "unknown" };
    expect(matchesLinuxFilter(placeholder, "native-or-proton")).toBe(true);
    expect(shouldSkipForLinux(placeholder, "native-or-proton")).toBe(false);
    expect(hasCompatData(placeholder)).toBe(false);
    expect(hasCompatData({ deckStatus: "unsupported" })).toBe(true);
  });

  it("builds badges in display order", () => {
    expect(
      getLinuxBadges({ platforms: ["Linux"], protonTier: "gold", deckStatus: "verified" }).map(
        (b) => b.label
      )
    ).toEqual(["Native Linux", "Proton Gold", "Deck Verified"]);
    expect(
      getLinuxBadges({ platforms: ["PC (Microsoft Windows)"], protonTier: "pending" })
    ).toEqual([]);
    expect(getLinuxBadges({ deckStatus: "unsupported" })[0]?.tone).toBe("bad");
  });
});

describe("auto-search policy", () => {
  const win = ["PC (Microsoft Windows)"];
  it("never skips under off", () => {
    expect(shouldSkipForLinux({ platforms: win }, "off")).toBe(false);
  });
  it("native skips Windows-only games but not unknown ones", () => {
    expect(shouldSkipForLinux({ platforms: win }, "native")).toBe(true);
    expect(shouldSkipForLinux({ platforms: null }, "native")).toBe(false);
    expect(shouldSkipForLinux({ platforms: ["Linux"] }, "native")).toBe(false);
  });
  it("native-or-proton spares Proton-playable games", () => {
    expect(shouldSkipForLinux({ platforms: win, protonTier: "gold" }, "native-or-proton")).toBe(
      false
    );
    expect(shouldSkipForLinux({ platforms: win, protonTier: "borked" }, "native-or-proton")).toBe(
      true
    );
  });
});
