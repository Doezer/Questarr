import { describe, expect, it } from "vitest";
import { platformBadgeSummary, shortPlatformName } from "@/lib/platform-labels";

describe("platform labels", () => {
  it("shortens known names and strips brackets from unknown ones", () => {
    expect(shortPlatformName("PC (Microsoft Windows)")).toBe("PC");
    expect(shortPlatformName("PlayStation 5")).toBe("PS5");
    expect(shortPlatformName("Atari 2600 (VCS)")).toBe("Atari 2600");
    expect(shortPlatformName("Amiga")).toBe("Amiga");
  });

  it("keeps two badges and counts the rest, ignoring duplicates", () => {
    expect(platformBadgeSummary(["A", "B", "B", "C", "D"])).toEqual({
      shown: ["A", "B"],
      extra: 2,
    });
    expect(platformBadgeSummary(null)).toEqual({ shown: [], extra: 0 });
  });
});
