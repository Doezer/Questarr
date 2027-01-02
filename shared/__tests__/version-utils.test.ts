import { describe, it, expect } from "vitest";
import {
  compareVersions,
  extractVersionFromReleaseName,
  carriesBaseGameVersion,
  inferReleaseCategory,
  isReleasePossiblyNewer,
  parseVersion,
} from "../version-utils";

describe("extractVersionFromReleaseName", () => {
  it.each([
    ["Cyberpunk.2077.v2.12-GOG", "v2.12"],
    ["Hades.II.v123456-RUNE", "v123456"],
    ["setup_baldurs_gate_3_v4.1.1.6072089_(64bit)_(74309).exe", "v4.1.1.6072089"],
    ["Elden Ring [v 1.10] [FitGirl Repack]", "v1.10"],
    ["Starfield.Update.1.7.23-RUNE", "v1.7.23"],
    ["Starfield.Update.v1.7.29-RUNE", "v1.7.29"],
    ["Valheim.Build.12345678-P2P", "Build 12345678"],
    ["Game build_998 Linux", "Build 998"],
    ["Game.v1.0.Update.v1.1-RUNE", "v1.1"], // the update's target wins
    ["Game.v1.0.Update.v2-RUNE", "v2"],
    ["Game.v1.0.to.v1.1.Patch-RUNE", "v1.1"], // highest of several
    ["Game.v1.0.to.1.1.Patch-RUNE", "v1.1"], // the target without "v"
    ["Game.v1.4.Update.Build.5000-RUNE", "Build 5000"], // the update's build target wins
    ["Game.Update.v1.0.to.v1.1-RUNE", "v1.1"], // an update's target, not its start
    ["Game.Update.1.0.to.1.1-RUNE", "v1.1"], // the same without "v"
    ["Game.Update.v1.0.to.1.1-RUNE", "v1.1"], // or with only one end prefixed
    ["Game.Update.v1.10.20-RUNE", "v1.10.20"], // not the tail "10.20"
    ["Game.Update.v1.2.Win.11.0-RUNE", "v1.2"], // a number outside a range is not a target
    ["Game.Update.Build.1000.to.Build.1200-RUNE", "Build 1200"], // same for build ranges
    ["Game.Patch.Build.1000.to.Build.1200-RUNE", "Build 1200"], // without the word Update too
    ["Game.Update.Build.1000.to.1200-RUNE", "Build 1200"], // a bare build target
    ["Game.Build.1000.to.1200.Patch-RUNE", "Build 1200"],
    ["Game.Patch.v1.2-RUNE", "v1.2"], // "Patch" names its target like "Update"
    ["Game.Patch.1.2-RUNE", "v1.2"],
    [
      "[DL] Nivalis Nights [P] [RUS + ENG + 9 / ENG] (2026, Adventure) (1.1.0071) [Portable]",
      "v1.1.0071",
    ],
    ["[DL] Game [P] [ENG] (2024, RPG) (1.2.3 + 2 DLC) [Scene]", "v1.2.3"],
    ["[DL] Game [P] [ENG] (2024, RPG) (Build 12345) [Portable]", "Build 12345"],
    ["[DL] Game [P] [ENG] (2024, RPG) (v1 2) (Build 123)", "v1.2"],
    ["[DL] Game [P] [ENG] (2024, RPG) (v1.0 to v1.2) [Patch]", "v1.2"],
    ["[DL] Game [P] [ENG] (2024, RPG) (Build 1000 to Build 1200) [Patch]", "Build 1200"],
    ["[DL] Game [P] [ENG] (2024, RPG) (1.0 - 1.2) [Patch]", "v1.2"],
    ["[DL] Game [P] [ENG] (2024, RPG) (Build 1000 - 1200) [Patch]", "Build 1200"],
    ["[DL] Game [P] [ENG] (2024, RPG) (1.0 - 1.2) (Update 1.0 to 1.2)", "v1.2"],
    ["[DL] Game [P] [ENG] (2024, RPG) (1.0 - 1.2) (Update 1.2)", "v1.2"],
    ["[DL] Game [P] [ENG] (2024, RPG) (1.0 - 1.2) (Update.v1.0.to.v1.2)", "v1.2"],
    ["[DL] Game [P] [ENG] (2024, RPG) (1.0 - 1.2) (Update_v1.0_to_v1.2)", "v1.2"],
    ["[DL] Game [P] [ENG] (2024, RPG) (1.0 - 1.2) [Update] (v1.0 to v1.2)", "v1.2"],
    ["[DL] Game [P] [ENG] (2024, RPG) (1.0 - 1.2) [Update] [4.25 GB]", "v1.2"], // a size
    ["[DL] Game [P] [ENG] (2024, RPG) (1.0 - 1.2) [Update] [4.25.GB]", "v1.2"],
    ["[DL] Game [P] [ENG] (2024, RPG) (1.0 - 1.2) (Update.v1.0.to.v1.2.GB)", "v1.2"], // a tag
    [
      "[DL] Game [P] [ENG] (2024, RPG) (Build 1000 - 1200) (Update.Build.1000.to.Build.1200.GB)",
      "Build 1200",
    ],
    [
      "[DL] Game [P] [ENG] (2024, RPG) (Build 1000 - 1200) (Update.Build.1000.to.Build.1200)",
      "Build 1200",
    ],
    [
      "[DL] Game [P] [ENG] (2024, RPG) (Build 1000 - 1200) [Update] (Build 1000 to 1200)",
      "Build 1200",
    ],
    ["[DL] Patch Quest [P] [ENG] (2024, RPG) (1.2)", "v1.2"],
    ["Game.v1.2.Repack-PREDATOR", "v1.2"], // a group name is not a pre-release tag
    ["Game.Crackfix.v1.2-RUNE", "v1.2"], // "fix" inside a word is no qualifier
  ])("finds the version in %s", (name, expected) => {
    expect(extractVersionFromReleaseName(name)).toBe(expected);
  });

  it.each([
    "Test.Game-RUNE",
    "Some.Game.Update.2-CODEX", // second update pack, not a version
    "Game.x64v2.Edition", // "v2" glued to a word
    "Game.dev1.2.Repack",
    "Game.Update.v1.2-beta-RUNE", // pre-releases: a stable v1.2 would supersede it
    "Game.v2.0.RC1-GOG",
    "Game v1.3 Preview",
    "Game.v1.2.Early.Access-P2P", // qualifiers that order differently from the bare number
    "Game.Update.v1.2.Hotfix-RUNE",
    "Game.v1.2.Fix-RUNE",
    "Game.Hotfix.v1.2-RUNE", // the qualifier can come first too
    "Game.Update.v1.2b-RUNE", // a letter-suffixed version is not cut short to v1
    "Game.v1.2b-RUNE",
    "Game.Beta.v1.2-RUNE",
    "Game.Early.Access.v1.2-RUNE",
    "Game.v1.2.Update-RUNE", // an update whose target isn't named
    "Game.v1.2.Update.2-CODEX",
    "Game.v1.2.Patch-RUNE",
    "[DL] Game [P] [ENG] (2024, RPG) (v1.0) [Patch]",
    "[Patch] Game [P] [ENG] (2024, RPG) (v1.0)",
    "[DL] Game [P] [ENG] (2024, RPG) (Build 1000 - 1200 MB) [Update]",
    // an update that disagrees with the listed range
    "[DL] Game [P] [ENG] (2024, RPG) (1.0 - 1.2) (Update 2.0 to 2.1)",
    "[DL] Game [P] [ENG] (2024, RPG) (1.0 - 1.2) (Update 1.1 to 1.2)",
    "[DL] Game [P] [ENG] (2024, RPG) (1.0 - 1.2) (Update 1.2 - 2.0)",
    "[DL] Game [P] [ENG] (2024, RPG) (1.0 - 1.2) (Update 1.2) (Update 2.0 to 2.1)",
    "[DL] Game [P] [ENG] (2024, RPG) (Build 1000 - 1200) (Update Build 1200 - 1300)",
    "[DL] Game [P] [ENG] (2024, RPG) (Build 1000 - 1200) (Update Build 2000 to 2100)",
    "[DL] Game [P] [ENG] (2024, RPG) (1.0 - 1.2) [Update] (v2.0 to v2.1)",
    "[DL] Game [P] [ENG] (2024, RPG) (1.0 - 1.2) (Update.v2.0.to.v2.1)",
    "[DL] Game [P] [ENG] (2024, RPG) (Build 1000 - 1200) [Update] (Build 2000 to 2100)",
    "[DL] Game [P] [ENG] (2024, RPG) (Build 1000 - 1200) (Update.Build.1000.to.Build.1200.50)",
    "[DL] Game [P] [ENG] (2024, RPG) (Build 1000 - 1200) (Update Build 1000 to 1200 MB)",
    // a further end after the range
    "[DL] Game [P] [ENG] (2024, RPG) (1.0 - 1.2) (Update v1.0 to v1.2 to v2.0)",
    "[DL] Game [P] [ENG] (2024, RPG) (Build 1000 - 1200) (Update Build 1000 to 1200 to 1300)",
  ])("finds nothing in %s", (name) => {
    expect(extractVersionFromReleaseName(name)).toBeNull();
  });
});

describe("parseVersion", () => {
  it("accepts user-typed forms", () => {
    expect(parseVersion("1.2.3")).toEqual({ kind: "version", parts: [1, 2, 3] });
    expect(parseVersion(" V1.05 ")).toEqual({ kind: "version", parts: [1, 5] });
    expect(parseVersion("Build 42")).toEqual({ kind: "build", parts: [42] });
  });

  it("rejects free text", () => {
    expect(parseVersion("latest")).toBeNull();
    expect(parseVersion("1.2 hotfix")).toBeNull();
    expect(parseVersion("")).toBeNull();
    expect(parseVersion(null)).toBeNull();
  });
});

describe("compareVersions", () => {
  it("compares dotted versions segment by segment", () => {
    expect(compareVersions("v1.10", "v1.9")).toBe(1);
    expect(compareVersions("1.2", "v1.2.0")).toBe(0);
    expect(compareVersions("v1.2", "1.2.1")).toBe(-1);
  });

  it("compares build numbers and bare numbers", () => {
    expect(compareVersions("Build 200", "build 100")).toBe(1);
    expect(compareVersions("v123457", "v123456")).toBe(1);
  });

  it("returns null across numbering schemes", () => {
    expect(compareVersions("Build 200", "v1.2")).toBeNull();
    expect(compareVersions("v20231005", "v1.2")).toBeNull();
    expect(compareVersions("latest", "v1.2")).toBeNull();
  });
});

describe("inferReleaseCategory", () => {
  it("files full-game editions as the main game", () => {
    expect(inferReleaseCategory("The.Witcher.3.Complete.Edition.v4.04-GOG")).toBe("main");
    expect(inferReleaseCategory("Game.GOTY.v2.0.incl.DLC-GOG")).toBe("main");
  });

  it("keeps real DLC and a confident AI classification", () => {
    expect(inferReleaseCategory("Game.Season.Pass.DLC-RUNE")).toBe("dlc");
    expect(inferReleaseCategory("Game_DLC_v5.0")).toBe("dlc"); // "_" separates words too
    expect(inferReleaseCategory("Game.Season.Pass.v5.0")).toBe("dlc");
    expect(inferReleaseCategory("Game.Downloadable.Content.v5.0")).toBe("dlc");
    expect(inferReleaseCategory("Game.Add-On.v5.0")).toBe("packs");
    expect(inferReleaseCategory("Expansion.Name.v5.0", "dlc", 0.95)).toBe("dlc");
    expect(inferReleaseCategory("Game.Complete.Edition-GOG", "dlc", 0.95)).toBe("dlc");
  });
});

describe("carriesBaseGameVersion", () => {
  it("follows the stored category when there is one", () => {
    expect(carriesBaseGameVersion("Expansion.Name.v5.0", "dlc")).toBe(false);
    expect(carriesBaseGameVersion("Game.Season.Pass.DLC.v2.0", "update")).toBe(true);
  });

  it("reads the title otherwise, counting editions as the full game", () => {
    expect(carriesBaseGameVersion("Game.v1.2-RUNE", null)).toBe(true);
    expect(carriesBaseGameVersion("Game.GOTY.v2.0.incl.DLC-GOG", null)).toBe(true);
    expect(carriesBaseGameVersion("Game.Season.Pass.DLC.v5.0-RUNE", null)).toBe(false);
    expect(carriesBaseGameVersion("Game.OST-RUNE", undefined)).toBe(false);
  });
});

describe("isReleasePossiblyNewer", () => {
  it("is true when nothing is known", () => {
    expect(isReleasePossiblyNewer("Game.Update.v1.1-RUNE", null)).toBe(true);
    expect(isReleasePossiblyNewer("Game.Update-RUNE", "v1.2")).toBe(true);
    expect(isReleasePossiblyNewer("Game.Update.v1.2b-RUNE", "v1")).toBe(true);
    expect(isReleasePossiblyNewer("Game.Update.v1.1-RUNE", "latest")).toBe(true);
  });

  it("is false for an equal or older release", () => {
    expect(isReleasePossiblyNewer("Game.Update.v1.1-RUNE", "v1.1")).toBe(false);
    expect(isReleasePossiblyNewer("Game.Update.v1.1-RUNE", "1.2")).toBe(false);
  });

  it("is true for a newer release", () => {
    expect(isReleasePossiblyNewer("Game.Update.v1.3-RUNE", "1.2")).toBe(true);
  });

  // Hotfixes and pre-releases have no readable version, but they sit next to the number they
  // are built on: one the installed version is clearly past is not newer.
  it.each([
    ["Game.v7.10.hotfix.2.REPACK-KaOs", "v9.00"],
    ["Game.Collectors.Edition.v4.00.HotFix.2-GOG", "v9.00"],
    ["Game_7.00 hotfix 1_(74365)_win_gog", "v9.00"], // no "v", but a dotted number
    ["Game: Edition v.5.10 hotfix 3a [GOG]", "v9.00"], // "v." prefix
    ["Game Edition v4 00 HotFix 2 (GOG)", "v9.00"], // spaced
    ["Game v3 30 HotFix 3-GOG", "v9.00"],
    ["Game Pack Update v8 00 Hotfix 3-RUNE", "v9.00"], // an update named by its hotfix
    ["Game.Hotfix.v1.2-RUNE", "v2.0"], // qualifier first
    ["Game.v2.0.RC1-GOG", "v3.1"],
    ["Game v0.9.1 Early Access (Build 12345) [KaOs]", "v1.0"],
    ["Game.v5.Hotfix-RUNE", "v6"], // a single-part base compares by itself
  ])("is false for %s against %s", (name, installed) => {
    expect(isReleasePossiblyNewer(name, installed)).toBe(false);
  });

  it.each([
    ["Game.v7.10.hotfix.2-GOG", "v7.10"], // a hotfix of the installed version
    ["Game.v7.10.hotfix.2-GOG", "v7.10.5"],
    ["Game.v7.10.hotfix.2-GOG", "v7.11"], // a hotfix of 7.10 might be numbered 7.11
    ["Game.v2.0.RC1-GOG", "v2.0"], // not proven: only parts above the last one count
    ["Game Hotfix 3-CODEX", "v9.00"], // a hotfix count is no base version
    ["Game.v6.00.hotfix.5.UPDATE-KaOs", "v9.00"], // an update with no target named
    ["Game.v7.10.hotfix.2-GOG", "Build 1234"], // other numbering schemes
    ["Game.v7.10.hotfix.2-GOG", "v20231005"],
    ["Game.v20231005.hotfix-GOG", "v9.00"],
    ["Game.v0.9.Early.Access.to.v1.2-GOG", "v1.0"], // a range may lead past the installed one
    ["Game.v1.0.Beta.to.v2.1-GOG", "v2.0"],
    ["Game.v1.0.Beta.to.2.1-GOG", "v2.0"],
    ["Game.v1.0.Beta.v2.1-GOG", "v2.0"], // another version after the qualified one
    ["Game.Update.Build.42.50.Hotfix.1-RUNE", "v43.0"], // a dotted build number is no base
    ["Game.Build.1491.50.Hotfix-RUNE", "v2.0"],
  ])("stays true for %s against %s", (name, installed) => {
    expect(isReleasePossiblyNewer(name, installed)).toBe(true);
  });

  it("does not change what the version extraction reads", () => {
    // The auto-grab relies on extraction alone, which must keep refusing qualified versions.
    expect(extractVersionFromReleaseName("Game.v7.10.hotfix.2.REPACK-KaOs")).toBeNull();
    expect(extractVersionFromReleaseName("Game_7.00 hotfix 1_(74365)_win_gog")).toBeNull();
  });
});

describe("spaced versions and major-number comparison", () => {
  it("reads a space-separated version like a dotted one", () => {
    expect(extractVersionFromReleaseName("SomeGame Update v7 1-GROUP")).toBe("v7.1");
    expect(extractVersionFromReleaseName("SomeGame Edition Update v4 3-GROUP")).toBe("v4.3");
    expect(extractVersionFromReleaseName("SomeGame_Update_v1_6_2-GROUP")).toBe("v1.6.2");
  });

  it("does not swallow build ids or sizes after the version", () => {
    expect(
      extractVersionFromReleaseName("SomeGame Edition v8 0 772884 772978 9 DLCs MULTi17 Repack")
    ).toBe("v8.0");
    expect(extractVersionFromReleaseName("SomeGame v1 5 GB Repack")).toBe("v1");
    expect(extractVersionFromReleaseName("SomeGame v1 2 5 GB Repack")).toBe("v1.2");
    expect(extractVersionFromReleaseName("SomeGame v1.2 1 234 MB Repack")).toBe("v1.2");
    expect(extractVersionFromReleaseName("SomeGame v1.2 3.5 GB Repack")).toBe("v1.2");
    expect(extractVersionFromReleaseName("SomeGame v1 2.5 GB Repack")).toBe("v1");
    expect(extractVersionFromReleaseName("Game v1.2 25-GB Repack")).toBe("v1.2");
    expect(extractVersionFromReleaseName("Game_v1.2_25_GB_Repack")).toBe("v1.2");
    expect(extractVersionFromReleaseName("Game v1.2 25 - GB Repack")).toBe("v1.2");
    expect(extractVersionFromReleaseName("Game v1.2 5 GiB Repack")).toBe("v1.2");
    expect(extractVersionFromReleaseName("Game v1 2 [FitGirl Repack]")).toBe("v1.2");
    expect(extractVersionFromReleaseName("Game v1 2 (Build 123)")).toBe("v1.2");
    expect(extractVersionFromReleaseName("Game v1 2 - GROUP")).toBe("v1.2");
    expect(extractVersionFromReleaseName("Game Update v7 1 to v7 2-GROUP")).toBe("v7.2");
    expect(extractVersionFromReleaseName("Game v1.2 2 DLCs Repack")).toBe("v1.2");
    expect(extractVersionFromReleaseName("Game v1.2 64-bit Repack")).toBe("v1.2");
  });

  it("orders a single-part version against a dotted one by major number", () => {
    expect(compareVersions("v5", "v7.3")).toBe(-1);
    expect(compareVersions("v8", "v7.3")).toBe(1);
    expect(compareVersions("v7.3", "v8")).toBe(-1);
    expect(compareVersions("v7", "v7.3")).toBeNull();
    expect(compareVersions("v20231005", "v1.2")).toBeNull();
  });

  it("filters older spaced releases against the installed version", () => {
    expect(isReleasePossiblyNewer("SomeGame Edition Update v5 2-GROUP", "v7.3")).toBe(false);
    expect(isReleasePossiblyNewer("SomeGame Edition v8 0 772884 Repack", "v7.3")).toBe(true);
  });
});
