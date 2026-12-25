/** @vitest-environment jsdom */
import { describe, it, expect } from "vitest";
import { stepPosition, visiblePages } from "../src/components/ManualViewer";
import { formatManualSize } from "../src/components/GameManuals";

describe("visiblePages", () => {
  it("shows the cover alone, then two-page spreads", () => {
    expect(visiblePages(1, 7, true)).toEqual([1]);
    expect(visiblePages(2, 7, true)).toEqual([2, 3]);
    expect(visiblePages(3, 7, true)).toEqual([2, 3]);
    expect(visiblePages(6, 7, true)).toEqual([6, 7]);
  });

  it("leaves the last page alone when the count is even", () => {
    expect(visiblePages(4, 4, true)).toEqual([4]);
  });

  it("shows one page at a time on narrow screens and clamps the position", () => {
    expect(visiblePages(3, 7, false)).toEqual([3]);
    expect(visiblePages(99, 7, false)).toEqual([7]);
    expect(visiblePages(1, 0, true)).toEqual([]);
  });
});

describe("stepPosition", () => {
  it("walks spreads forward and back", () => {
    expect(stepPosition(1, 7, true, 1)).toBe(2);
    expect(stepPosition(2, 7, true, 1)).toBe(4);
    expect(stepPosition(4, 7, true, -1)).toBe(2);
    expect(stepPosition(2, 7, true, -1)).toBe(1);
  });

  it("stops at both ends", () => {
    expect(stepPosition(1, 7, true, -1)).toBe(1);
    expect(stepPosition(6, 7, true, 1)).toBe(7);
    expect(stepPosition(7, 7, false, 1)).toBe(7);
    expect(stepPosition(1, 7, false, -1)).toBe(1);
  });
});

describe("formatManualSize", () => {
  it("formats KB and MB", () => {
    expect(formatManualSize(500)).toBe("1 KB");
    expect(formatManualSize(2_500)).toBe("3 KB");
    expect(formatManualSize(12_300_000)).toBe("12.3 MB");
  });
});
