import { describe, expect, it } from "vitest";
import {
  parseRequirementSet,
  parseSizeMb,
  parseSteamPcRequirements,
  parseVramMb,
  requirementsHtmlToLines,
} from "../system-requirements.js";

const LIST_HTML =
  '<strong>Minimum:</strong><br><ul class="bb_ul"><li><strong>OS *:</strong> Windows 10 64-bit<br></li>' +
  "<li><strong>Processor:</strong> Intel Core i5-2500K &amp; AMD FX-6300<br></li>" +
  "<li><strong>Memory:</strong> 8 GB RAM<br></li>" +
  "<li><strong>Graphics:</strong> NVIDIA GeForce GTX 960 with 4 GB VRAM<br></li>" +
  "<li><strong>DirectX:</strong> Version 11<br></li>" +
  "<li><strong>Storage:</strong> 50 GB available space<br></li>" +
  "<li><strong>Additional Notes:</strong> SSD recommended<br></li></ul>";

describe("requirementsHtmlToLines", () => {
  it("splits list items and br-separated text, strips tags and entities", () => {
    expect(requirementsHtmlToLines("<b>A:</b> x &amp; y<br>B: z<br/>")).toEqual([
      "A: x & y",
      "B: z",
    ]);
  });
});

describe("requirementsHtmlToLines hardening", () => {
  it("does not leave a tag behind from nested fragments", () => {
    expect(requirementsHtmlToLines("A: <<b>script>x")[0]).not.toContain("<");
    expect(requirementsHtmlToLines("A: <scr<b>ipt>x")[0]).not.toContain("<script");
  });
});

describe("parseSizeMb", () => {
  it("converts units to megabytes", () => {
    expect(parseSizeMb("8 GB RAM")).toBe(8192);
    expect(parseSizeMb("512MB")).toBe(512);
    expect(parseSizeMb("1,5 GB")).toBe(1536);
    expect(parseSizeMb("1,500 MB")).toBe(1500);
    expect(parseSizeMb("0,0625 GB")).toBe(64);
    expect(parseSizeMb("1,500.5 MB")).toBe(1501);
    expect(parseSizeMb("0,125 GB")).toBe(128);
    expect(parseVramMb("1,000,000 MB VRAM")).toBe(1000000);
    expect(parseSizeMb("1,000,000 MB")).toBe(1000000);
    expect(parseSizeMb("1,5 GB")).toBe(1536);
    expect(parseSizeMb("1 TB")).toBe(1024 * 1024);
  });
  it("returns null when there is no size", () => {
    expect(parseSizeMb("lots")).toBeNull();
    expect(parseSizeMb("1.234.567 MB")).toBeNull();
    expect(parseSizeMb("1,5,3 GB")).toBeNull();
  });
});

describe("parseVramMb", () => {
  it("reads a label glued to the unit", () => {
    expect(parseVramMb("GTX 960 4GBVRAM")).toBe(4096);
    expect(parseVramMb("4GB+ of VRAM")).toBe(4096);
  });
  it("does not take a longer unit for GB or MB", () => {
    expect(parseVramMb("4 GBytes of VRAM")).toBeNull();
    expect(parseVramMb("512 MBit VRAM")).toBeNull();
  });
  it("skips shared memory in notes", () => {
    const notes = "Additional Notes: Shared VRAM 8 GB; dedicated VRAM 2 GB";
    expect(parseRequirementSet(notes)?.vramMb).toBe(2048);
  });
  it("reads an explicit VRAM amount only", () => {
    expect(parseVramMb("GTX 960 with 4 GB VRAM")).toBe(4096);
    expect(parseVramMb("RX 580 (8GB of video memory)")).toBe(8192);
    expect(parseVramMb("GTX 1060 6GB")).toBeNull();
  });
});

describe("parseRequirementSet", () => {
  it("parses a typical Steam list", () => {
    expect(parseRequirementSet(LIST_HTML)).toEqual({
      os: "Windows 10 64-bit",
      cpu: "Intel Core i5-2500K & AMD FX-6300",
      gpu: "NVIDIA GeForce GTX 960 with 4 GB VRAM",
      ramMb: 8192,
      vramMb: 4096,
      diskMb: 50 * 1024,
      notes: "SSD recommended",
    });
  });
  it("keeps the first graphics line and VRAM from a later memory line", () => {
    const set = parseRequirementSet("Graphics: GTX 960<br>Graphics Memory: 2 GB VRAM");
    expect(set).toMatchObject({ gpu: "GTX 960", vramMb: 2048 });
  });
  it("reads a Graphics Memory line as VRAM, whatever its order", () => {
    const set = parseRequirementSet("Graphics Memory: 4 GB<br>Graphics: GTX 960");
    expect(set).toMatchObject({ gpu: "GTX 960", vramMb: 4096 });
  });
  it("accepts alternative labels", () => {
    const set = parseRequirementSet(
      "<strong>OS:</strong> Win 7<br><strong>Hard Drive:</strong> 2 GB<br><strong>Video Card:</strong> GT 730<br><strong>RAM:</strong> 4096 MB"
    );
    expect(set).toMatchObject({ os: "Win 7", diskMb: 2048, gpu: "GT 730", ramMb: 4096 });
  });
  it("leaves unparsable sizes null and returns null for empty input", () => {
    expect(parseRequirementSet("Memory: plenty<br>Processor: i5")).toMatchObject({
      ramMb: null,
      cpu: "i5",
    });
    expect(parseRequirementSet("<strong>Minimum:</strong>")).toBeNull();
    expect(parseRequirementSet(undefined)).toBeNull();
  });
});

describe("parseSteamPcRequirements", () => {
  it("handles both sets", () => {
    const result = parseSteamPcRequirements(
      { minimum: LIST_HTML, recommended: "Memory: 16 GB" },
      42
    );
    expect(result.steamAppId).toBe(42);
    expect(result.source).toBe("steam");
    expect(result.minimum?.ramMb).toBe(8192);
    expect(result.recommended?.ramMb).toBe(16384);
  });
  it("treats Steam's empty array as no requirements", () => {
    expect(parseSteamPcRequirements([], 7)).toEqual({
      steamAppId: 7,
      minimum: null,
      recommended: null,
      source: "steam",
      version: 2,
    });
  });
  // Wording taken from real Steam store pages.
  it("reads a size with SSD before the unit and video memory named in the notes", () => {
    const set = parseRequirementSet(
      "<ul><li>Storage: 60 SSD GB available space</li><li>Additional Notes: VRAM 6 GB</li></ul>"
    );
    expect(set?.diskMb).toBe(61440);
    expect(set?.vramMb).toBe(6144);
    expect(parseVramMb("GTX 970 / RX 480 (4GB+ of VRAM)")).toBe(4096);
  });
});
