import { describe, expect, it } from "vitest";
import { sortLibraryGames } from "@/lib/game-sort";
import { hardwareRanks, matchesHardwareFilter, pickProfile } from "@/lib/hardware-fit";
import type { Game, HardwareProfile } from "@shared/schema";

const requirements = (minimumRamMb: number, recommendedRamMb: number) => ({
  steamAppId: 1,
  minimum: {
    os: null,
    cpu: null,
    gpu: null,
    vramMb: null,
    diskMb: null,
    notes: null,
    ramMb: minimumRamMb,
  },
  recommended: {
    os: null,
    cpu: null,
    gpu: null,
    vramMb: null,
    diskMb: null,
    notes: null,
    ramMb: recommendedRamMb,
  },
});

const game = (id: string, extra: Record<string, unknown> = {}) =>
  ({ id, title: id, steamAppId: 1, addedAt: "2026-01-01", ...extra }) as unknown as Game;

const profile = (id: string, extra: Record<string, unknown> = {}) =>
  ({ id, name: id, ramMb: 16384, ...extra }) as unknown as HardwareProfile;

const GAMES = [
  game("heavy", { systemRequirements: requirements(32768, 65536) }),
  game("no-data"),
  game("light", { systemRequirements: requirements(4096, 8192) }),
  game("fair", { systemRequirements: requirements(8192, 32768) }),
];

describe("hardware fit", () => {
  const ranks = hardwareRanks(GAMES, profile("pc"));

  it("sorts the best fit first and games known not to run last", () => {
    expect(sortLibraryGames(GAMES, "hardware-fit", ranks).map((g) => g.id)).toEqual([
      "light",
      "fair",
      "no-data",
      "heavy",
    ]);
  });

  it("keeps only the games that should run", () => {
    const shown = (mode: "runs" | "recommended") =>
      GAMES.filter((g) => matchesHardwareFilter(ranks.get(g.id), mode)).map((g) => g.id);
    expect(shown("runs")).toEqual(["light", "fair"]);
    expect(shown("recommended")).toEqual(["light"]);
  });

  it("prefers the picked profile, then the library default, then the first", () => {
    const profiles = [profile("a"), profile("b", { isDefaultFilter: true })];
    expect(pickProfile(profiles, "a")?.id).toBe("a");
    expect(pickProfile(profiles, "deleted")?.id).toBe("b");
    expect(pickProfile([profile("a")])?.id).toBe("a");
    expect(pickProfile([])).toBeUndefined();
  });
});
