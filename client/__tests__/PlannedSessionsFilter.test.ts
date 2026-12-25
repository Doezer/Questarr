import { describe, it, expect } from "vitest";
import { hasMultiplayerMode } from "@/components/PlannedSessions";

describe("hasMultiplayerMode", () => {
  it("accepts co-op, multiplayer and split screen modes", () => {
    for (const mode of ["Co-operative", "Multiplayer", "Split screen", "Battle Royale"]) {
      expect(hasMultiplayerMode({ gameModes: ["Single player", mode] })).toBe(true);
    }
  });

  it("rejects single player and missing modes", () => {
    expect(hasMultiplayerMode({ gameModes: ["Single player"] })).toBe(false);
    expect(hasMultiplayerMode({ gameModes: null })).toBe(false);
    expect(hasMultiplayerMode({})).toBe(false);
  });
});
