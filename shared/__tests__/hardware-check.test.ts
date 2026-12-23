import { describe, expect, it } from "vitest";
import database from "../data/hardware-db.json";
import { checkHardware, type CheckedHardware } from "../hardware-check";
import { extractCpuModels, extractGpuModels } from "../hardware-models";
import { parseSteamPcRequirements } from "../system-requirements";

const line = (label: string, value: string) => `<li>${label}: ${value}</li>`;
const requirements = parseSteamPcRequirements(
  {
    minimum:
      line("Processor", "Intel Core i5-4460 / AMD Ryzen 3 1200") +
      line("Memory", "8 GB RAM") +
      line("Graphics", "NVIDIA GeForce GTX 970 or AMD Radeon RX 580, 4 GB VRAM") +
      line("Storage", "50 GB"),
    recommended:
      line("Processor", "Intel Core i7-8700K") +
      line("Memory", "16 GB RAM") +
      line("Graphics", "NVIDIA GeForce RTX 2060"),
  },
  1
);
const game = { systemRequirements: requirements, deckStatus: "playable" };
const pc: CheckedHardware = {
  cpuName: "Intel(R) Core(TM) i7-8700K CPU @ 3.70GHz",
  gpuName: "NVIDIA GeForce RTX 3060",
  ramMb: 16384,
};
const check = (hardware: CheckedHardware) => checkHardware(game, hardware, database);

describe("model names", () => {
  it("reads card and processor models out of requirement text", () => {
    expect(extractGpuModels("GeForce® GTX 1660Ti / Radeon RX 5700 XT / Intel Arc A750")).toEqual([
      "gtx 1660 ti",
      "rx 5700 xt",
      "arc a750",
    ]);
    expect(extractGpuModels("GeForce RTX 3060 Laptop GPU")).toEqual(["rtx 3060 laptop"]);
    expect(extractCpuModels("AMD FX(tm)-6300 or Core i5 2500K @ 3.3 GHz")).toEqual([
      "i5-2500k",
      "fx-6300",
    ]);
    expect(extractCpuModels("Intel Core i5 3.0 GHz")).toEqual([]);
    expect(extractCpuModels("Intel Core i7-1065G7")).toEqual(["i7-1065g7"]);
    expect(extractGpuModels("GTX 970 or mobile equivalent")).toEqual(["gtx 970"]);
    expect(extractGpuModels("GTX 1060 / RTX 3060 Laptop")).toEqual(["gtx 1060", "rtx 3060 laptop"]);
  });

  it("reads spellings written without spaces and laptop markers after a memory size", () => {
    expect(extractGpuModels("RX6800XT / RTX4070TiSuper")).toEqual([
      "rtx 4070 ti super",
      "rx 6800 xt",
    ]);
    // A variant the table lacks is kept, not dropped.
    expect(extractCpuModels("AMD FX-8370E")).toEqual(["fx-8370e"]);
    expect(extractGpuModels("RTX3080LaptopGPU")).toEqual(["rtx 3080 laptop"]);
    // A marker glued to the model is still a marker.
    expect(extractGpuModels("RTX3060TiLaptop / GTX1650Max-Q")).toEqual([
      "rtx 3060 ti laptop",
      "gtx 1650 laptop",
    ]);
    expect(extractGpuModels("GTX 1650 (4 GB) with Max-Q Design")).toEqual(["gtx 1650 laptop"]);
    expect(extractGpuModels("RTX 2000 Ada Generation Laptop GPU")).toEqual(["rtx 2000 laptop"]);
  });

  it("rejects a model that only starts like a listed one", () => {
    expect(extractGpuModels("GeForce RTX 4090D or Radeon RX 6800S")).toEqual([
      "rtx 4090d",
      "rx 6800s",
    ]);
    expect(extractGpuModels("RTX 3080 (16 GB, Laptop)")).toEqual(["rtx 3080 laptop"]);
  });
});

describe("checkHardware", () => {
  it("grades a PC against the recommended and minimum sets", () => {
    expect(check(pc)?.verdict).toBe("meets_recommended");
    expect(check({ ...pc, gpuName: "GTX 1060" })?.verdict).toBe("meets_minimum");
    expect(check({ ...pc, gpuName: "GTX 660" })?.verdict).toBe("below_minimum");
    expect(check({ ...pc, ramMb: 4096 })?.verdict).toBe("below_minimum");
  });

  it("never claims a game runs when a part cannot be matched", () => {
    const result = check({ ...pc, gpuName: "Some integrated graphics" });
    expect(result?.verdict).toBe("unknown");
    expect(result?.components).toContainEqual({ component: "gpu", level: "unknown" });
    expect(check({ ...pc, ramMb: null })?.verdict).toBe("unknown");
  });

  it("checks free space and video memory only when the profile gives them", () => {
    expect(check(pc)?.components.map((c) => c.component)).toEqual(["cpu", "gpu", "ram"]);
    expect(check({ ...pc, diskFreeMb: 1024 })?.verdict).toBe("insufficient_disk");
    expect(check({ ...pc, vramMb: 2048 })?.verdict).toBe("below_minimum");
  });

  it("can't tell when a failed alternative sits next to an unlisted one", () => {
    const either = {
      systemRequirements: parseSteamPcRequirements(
        { minimum: line("Graphics", "GeForce GTX 970 or Radeon HD 7870") },
        1
      ),
    };
    const gpu = (gpuName: string) =>
      checkHardware(either, { ...pc, gpuName }, database)?.components[0]?.level;
    expect(gpu("GTX 660")).toBe("unknown");
    expect(gpu("GTX 1060")).toBe("minimum");
  });

  it("can't tell when the alternative is from a family it doesn't read", () => {
    const level = (label: string, value: string) =>
      checkHardware(
        {
          systemRequirements: parseSteamPcRequirements({ minimum: line(label, value) }, 1),
        },
        { ...pc, gpuName: "GTX 660", cpuName: "Intel Core i3-2100" },
        database
      )?.components[0]?.level;
    expect(level("Graphics", "GTX 970 or Intel(R) Iris Xe")).toBe("unknown");
    expect(level("Processor", "Intel Core i7-8700K or AMD Phenom II X4")).toBe("unknown");
    expect(level("Graphics", "GTX 970 or Radeon RX Vega 10")).toBe("unknown");
    expect(level("Processor", "Intel Core i7-8700K or AMD A10-7850K")).toBe("unknown");
    expect(level("Graphics", "GTX 970 / Intel Arc Pro B60")).toBe("unknown");
    expect(level("Processor", "Intel Core i7-8700K or AMD A10-7850K with Radeon R7")).toBe(
      "unknown"
    );
    expect(level("Graphics", "GTX 970 or Radeon Vega 56")).toBe("unknown");
    expect(level("Graphics", "GTX 970 (Radeon HD 7870 not supported)")).toBe("below");
    expect(level("Graphics", "GTX 970 - Intel HD Graphics not supported")).toBe("below");
    expect(level("Graphics", "GTX 970 or AMD equivalent")).toBe("below");
    expect(level("Graphics", "NVIDIA GTX 970 or AMD card, driver 450, 1024x768")).toBe("below");
    expect(level("Graphics", "GTX 970 or AMD card with 4096 MB, DirectX 11")).toBe("below");
    expect(level("Graphics", "NVIDIA GeForce GTX 970 or better (4GB, 64-bit)")).toBe("below");
    expect(level("Graphics", "GTX 970 (Intel(R) HD Graphics not supported)")).toBe("below");
    // The exclusion stops at "or", so the alternative before it still counts.
    expect(level("Graphics", "Radeon Vega 8 or GTX 970 not supported on Linux")).toBe("unknown");
  });

  it("uses Steam's own rating for a Steam Deck profile", () => {
    expect(check({ presetKey: "steam-deck-oled" })?.verdict).toBe("deck_playable");
    expect(check({ presetKey: "steam-deck-oled", diskFreeMb: 1024 })?.verdict).toBe(
      "insufficient_disk"
    );
    const unrated = { ...game, deckStatus: null };
    const deck = { ...pc, presetKey: "steam-deck-oled" };
    expect(checkHardware(unrated, deck, database)?.verdict).toBe("unknown");
    expect(checkHardware(unrated, { ...deck, diskFreeMb: 1024 }, database)?.verdict).toBe(
      "insufficient_disk"
    );
  });

  it("gives nothing for a game without requirements", () => {
    expect(checkHardware({ systemRequirements: null }, pc, database)).toBeNull();
    expect(
      checkHardware({ systemRequirements: parseSteamPcRequirements([], 1) }, pc, database)
    ).toBeNull();
  });
});
