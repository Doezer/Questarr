import { describe, it, expect } from "vitest";
import {
  normalizeTitle,
  normalizeReleaseTitle,
  cleanReleaseName,
  parseFolderHints,
  parseSwitchTitleId,
  titleMatches,
  buildQueryVariants,
  strictMatchTitle,
  releaseMatchesGame,
  parseReleaseMetadata,
  parseJsonStringArray,
  matchesPlatformFilter,
  resolveGamePlatformPreference,
  resolveTargetPlatform,
  UNSUPPORTED_TARGET_PLATFORM,
  CANONICAL_PLATFORMS,
} from "../title-utils.js";

describe("title-utils", () => {
  describe("parseReleaseMetadata download sizes", () => {
    it("keeps the GB tag after an underscore-separated title number", () => {
      expect(parseReleaseMetadata("Donkey_Kong_Land_2_GB-GROUP").platform).toBe("GB");
    });

    it("keeps the 2 of Switch 2 when a size follows", () => {
      expect(parseReleaseMetadata("Game Nintendo Switch 2 GB-GROUP").platform).toBe("Switch 2");
    });

    it("keeps the GB tag after a dotted version", () => {
      expect(parseReleaseMetadata("Game v1.2 GB-GROUP").platform).toBe("GB");
      expect(parseReleaseMetadata("Game v1.2 25 GB").platform).toBeUndefined();
    });

    it("does not read a size unit as the Game Boy platform", () => {
      for (const size of [
        "25 GB",
        "25-GB",
        "25GB",
        "from 25 GB",
        "2.5 GB",
        "25 - GB",
        "1024 GB",
        "5 GiB",
        "25 GB_GOG",
        "25  GB",
        "25_GB",
      ]) {
        expect(parseReleaseMetadata(`SomeGame [Repack - ${size}]`).platform).toBeUndefined();
      }
      expect(parseReleaseMetadata("Donkey.Kong.Land.2.GB-GROUP").platform).toBe("GB");
      expect(parseReleaseMetadata("Game Switch 5 GiB 2 Players").platform).toBe("Switch");
      expect(parseReleaseMetadata("Tetris.1989.GB-GROUP").platform).toBe("GB");
      expect(parseReleaseMetadata("Some.Game.GB-GROUP").platform).toBe("GB");
      expect(parseReleaseMetadata("Some Game (Game Boy)").platform).toBe("GB");
    });
  });

  describe("normalizeReleaseTitle", () => {
    it("collapses newlines and repeated spaces into single spaces", () => {
      expect(normalizeReleaseTitle("  Game - Stand Alone\n      \n  ANB_Seth\t 8.67 ГБ  ")).toBe(
        "Game - Stand Alone ANB_Seth 8.67 ГБ"
      );
    });

    it("keeps scene release names intact", () => {
      expect(normalizeReleaseTitle("Game.Name.v1.2-GROUP")).toBe("Game.Name.v1.2-GROUP");
    });

    it("stringifies numeric titles and maps missing ones to an empty string", () => {
      expect(normalizeReleaseTitle(2026)).toBe("2026");
      expect(normalizeReleaseTitle(undefined)).toBe("");
      expect(normalizeReleaseTitle(null)).toBe("");
      expect(normalizeReleaseTitle({ foo: "bar" })).toBe("");
    });

    it("reads the text node of a title element parsed with attributes", () => {
      expect(normalizeReleaseTitle({ "#text": "Game\n  Name", "@_lang": "ru" })).toBe("Game Name");
    });
  });

  describe("normalizeTitle", () => {
    it("should normalize titles correctly", () => {
      expect(normalizeTitle("The Witcher 3: Wild Hunt")).toBe("the witcher 3 wild hunt");
      expect(normalizeTitle("Game!   Title?")).toBe("game title");
      expect(normalizeTitle("   Leading and Trailing   ")).toBe("leading and trailing");
    });

    it("should handle empty strings", () => {
      expect(normalizeTitle("")).toBe("");
    });
  });

  describe("cleanReleaseName", () => {
    it("should clean release names by removing tags", () => {
      expect(cleanReleaseName("Game.Name.2023.1080p.BluRay.x264-GROUP")).toBe("Game Name");
      expect(cleanReleaseName("Title_With_Underscores_v1.0-GROUP")).toBe("Title With Underscores");
      expect(cleanReleaseName("Title.With.Dots.PROPER.REPACK-GROUP")).toBe("Title With Dots");
    });

    it("should remove common version patterns", () => {
      expect(cleanReleaseName("Game.v1.2.3-GROUP")).toBe("Game");
      expect(cleanReleaseName("Game.Build.123-GROUP")).toBe("Game");
    });

    it("should handle bracketed content correctly", () => {
      expect(cleanReleaseName("Game (2023) [1080p]")).toBe("Game");
      expect(cleanReleaseName("Game (Special Edition)")).toBe("Game (Special Edition)");
    });

    it("should replace 'and' with '&' for better matching", () => {
      expect(cleanReleaseName("Tales And Tactics")).toBe("Tales & Tactics");
    });

    it("should remove years in range 1975-2040", () => {
      expect(cleanReleaseName("Game 2024")).toBe("Game");
      expect(cleanReleaseName("Game 1900")).toBe("Game 1900");
    });
  });

  describe("titleMatches", () => {
    it("should match identical and case-insensitive titles", () => {
      expect(titleMatches("Game Title", "game title")).toBe(true);
      expect(titleMatches("Game Title", "Game  Title")).toBe(true);
    });

    it("should match partial titles within word boundaries", () => {
      expect(titleMatches("The Witcher 3", "The Witcher 3: Wild Hunt")).toBe(true);
      expect(titleMatches("The Witcher 3: Wild Hunt", "The Witcher 3")).toBe(true);
    });

    it("should not match unrelated titles", () => {
      expect(titleMatches("Fable", "Fabletown")).toBe(false);
      expect(titleMatches("Game A", "Game B")).toBe(false);
    });

    it("does not treat a sequel as the same title", () => {
      expect(titleMatches("Dishonored 2", "Dishonored")).toBe(false);
      expect(titleMatches("Dishonored 2 2017", "Dishonored")).toBe(false);
      expect(titleMatches("Hades", "Hades II")).toBe(false);
      expect(titleMatches("The Witcher 3", "The Witcher 3: Wild Hunt")).toBe(true);
    });

    it("should require exact match for short titles", () => {
      expect(titleMatches("It", "It Follows")).toBe(false);
      expect(titleMatches("Sty", "Style")).toBe(false);
    });
  });

  describe("releaseMatchesGame", () => {
    it("matches the fallback's title words as whole words, not inside other words", () => {
      // "1" sat inside "v1.2.0" and "switch" in the [Switch] tag
      expect(
        releaseMatchesGame("[Switch] Super Mario Galaxy 2 (v1.2.0) (EU) SuperXCI-MBC", "1-2-Switch")
      ).toBe(false);
      // "3" sat inside "039s" (an HTML-escaped apostrophe)
      expect(
        releaseMatchesGame(
          "Luigi 039s-Mansion-2-HD-(v1-0-0-Ryujinx-Suyu-Switch-Emulator-MULTi10)-[FitGirl Repack]",
          "Luigi's Mansion 3"
        )
      ).toBe(false);
      expect(releaseMatchesGame("1-2-Switch [0100000000010000][v0].nsp", "1-2-Switch")).toBe(true);
      expect(
        releaseMatchesGame("[Switch NSP] Luigi's Mansion 3 + Update", "Luigi's Mansion 3")
      ).toBe(true);
    });

    it("matches possessives with the apostrophe dropped or spaced", () => {
      expect(releaseMatchesGame("Luigis.Mansion.3.NSW-VENOM", "Luigi's Mansion 3")).toBe(true);
      expect(releaseMatchesGame("Luigi s Mansion 3 [NSP]", "Luigi's Mansion 3")).toBe(true);
    });

    it("matches releases that glue the title words together", () => {
      expect(releaseMatchesGame("Left4Dead.2-GROUP", "Left 4 Dead 2")).toBe(true);
      expect(releaseMatchesGame("HalfLife.2-GROUP", "Half-Life 2")).toBe(true);
      expect(
        releaseMatchesGame("Marvels.SpiderMan.Remastered-GROUP", "Marvel's Spider-Man Remastered")
      ).toBe(true);
    });

    it("keeps glued-name matching on whole release words", () => {
      expect(releaseMatchesGame("HalfLife.2-GROUP", "Half-Life")).toBe(false);
      expect(releaseMatchesGame("HalfLife.2.0-GROUP", "Half-Life")).toBe(true);
      expect(releaseMatchesGame("HalfLife.II-GROUP", "Half-Life")).toBe(false);
      expect(releaseMatchesGame("Left4Dead.2-GROUP", "Left 4 Dead")).toBe(false);
      expect(releaseMatchesGame("Storage.Hunter-GROUP", "Rage")).toBe(false);
      expect(releaseMatchesGame("Assassins.Identity-GROUP", "Inside")).toBe(false);
      expect(releaseMatchesGame("Baldur s Gate 3-GOG", "Baldurs Gate")).toBe(false);
      expect(releaseMatchesGame("Baldur s Gate-GOG", "Baldurs Gate")).toBe(true);
      expect(releaseMatchesGame("Baldur s Gate 2.0-GOG", "Baldurs Gate")).toBe(true);
      expect(releaseMatchesGame("OriAndTheBlindForest-GROUP", "Ori and the Blind Forest")).toBe(
        true
      );
    });

    it("does not let an apostrophe variant match a numbered sequel to the base game", () => {
      expect(releaseMatchesGame("Baldur's.Gate.3-GOG", "Baldurs Gate")).toBe(false);
      expect(releaseMatchesGame("Baldurs.Gate.3-GOG", "Baldur's Gate")).toBe(false);
      expect(releaseMatchesGame("Baldur's.Gate.3-GOG", "Baldur's Gate 3")).toBe(true);
    });

    it("keeps normalizeTitle keys stable for accented titles", () => {
      // stored review holds and blacklist entries are keyed on this output
      expect(normalizeTitle("Pokémon Sword")).toBe("pok mon sword");
    });

    it("matches accented titles against plain-ASCII release names", () => {
      expect(releaseMatchesGame("[Switch] Pokemon Sword [D86E5AFC]", "Pokémon Sword")).toBe(true);
      expect(
        releaseMatchesGame("[Switch NSP] Pokémon: Let's Go, Eevee!", "Pokémon: Let's Go, Eevee!")
      ).toBe(true);
    });

    it("should match release name against game title", () => {
      expect(releaseMatchesGame("Game.Name.2023.1080p-GROUP", "Game Name")).toBe(true);
      expect(releaseMatchesGame("Stalker.2.Heart.of.Chornobyl-GROUP", "Stalker 2")).toBe(true);
    });

    it("should handle stopwords and numbers in fallback matching", () => {
      expect(releaseMatchesGame("The.Witcher.3.Wild.Hunt-GROUP", "Witcher 3")).toBe(true);
      expect(releaseMatchesGame("Stalker.2-GROUP", "Stalker 2")).toBe(true);
    });

    it("should not match if meaningful words are missing", () => {
      expect(releaseMatchesGame("Witcher.2-GROUP", "Stalker 2")).toBe(false);
      expect(releaseMatchesGame("Game.Name-GROUP", "Other Game")).toBe(false);
    });

    it("rejects a numbered or roman-numeral sequel of the wanted game", () => {
      expect(releaseMatchesGame("Dishonored.2-CODEX", "Dishonored")).toBe(false);
      expect(releaseMatchesGame("Hades.II.v1.0-RUNE", "Hades")).toBe(false);
      expect(releaseMatchesGame("DOOM.3.BFG.Edition-GOG", "DOOM")).toBe(false);
      expect(releaseMatchesGame("The.Witcher.3.Wild.Hunt-GOG", "The Witcher")).toBe(false);
      expect(releaseMatchesGame("Witcher.3.Wild.Hunt-GOG", "The Witcher")).toBe(false);
      expect(releaseMatchesGame("Dishonored-2", "Dishonored")).toBe(false);
      expect(releaseMatchesGame("Dishonored (2)", "Dishonored")).toBe(false);
      expect(releaseMatchesGame("Grand.Theft.Auto.V-RELOADED", "Grand Theft Auto")).toBe(false);
    });

    it("still matches the game itself, its editions and numbered titles", () => {
      expect(releaseMatchesGame("Dishonored-CODEX", "Dishonored")).toBe(true);
      expect(releaseMatchesGame("Dishonored.Definitive.Edition-GOG", "Dishonored")).toBe(true);
      expect(releaseMatchesGame("Dishonored.2-CODEX", "Dishonored 2")).toBe(true);
      expect(releaseMatchesGame("Hades.II.v1.0-RUNE", "Hades II")).toBe(true);
      expect(releaseMatchesGame("DOOM.2016.MULTi10-FitGirl", "DOOM")).toBe(true);
      expect(releaseMatchesGame("Hades.v1.38290-GOG", "Hades")).toBe(true);
      expect(releaseMatchesGame("Cyberpunk.2077.Phantom.Liberty-RUNE", "Cyberpunk 2077")).toBe(
        true
      );
      expect(releaseMatchesGame("Fallout.76-RUNE", "Fallout 76")).toBe(true);
    });

    it("does not read a dotted version number as a sequel", () => {
      expect(releaseMatchesGame("Dishonored.2.0-GROUP", "Dishonored")).toBe(true);
      expect(releaseMatchesGame("Hades.II.2.0-GROUP", "Hades")).toBe(false);
      expect(releaseMatchesGame("Dishonored.2.2017-GROUP", "Dishonored")).toBe(false);
    });

    it("still matches numbered updates and DLC of the game", () => {
      expect(releaseMatchesGame("Dishonored.Update.2-GROUP", "Dishonored")).toBe(true);
      expect(releaseMatchesGame("Hades.DLC.3-GROUP", "Hades")).toBe(true);
    });
  });

  describe("parseReleaseMetadata", () => {
    it("should extract metadata from release name", () => {
      const meta = parseReleaseMetadata("Game.Name.v1.2.GOG.Linux.Multi8-GROUP");
      expect(meta.gameTitle).toBe("Game Name");
      expect(meta.version).toBe("v1.2");
      expect(meta.group).toBe("GROUP");
      expect(meta.platform).toBe("Linux");
      expect(meta.drm).toBe("GOG");
      expect(meta.languages).toContain("Multi");
    });

    it("should detect scene status", () => {
      expect(parseReleaseMetadata("Game-GROUP").isScene).toBe(true);
      expect(parseReleaseMetadata("Game-P2P").isScene).toBe(false);
      expect(parseReleaseMetadata("Game-CRACK").isScene).toBe(false);
    });

    it("should handle bracketed groups", () => {
      expect(parseReleaseMetadata("[GROUP] Game Name").group).toBe("GROUP");
    });

    it("should detect modern and legacy platform aliases", () => {
      expect(parseReleaseMetadata("Game.PS5-GROUP").platform).toBe("PS5");
      expect(parseReleaseMetadata("Game.Win64-GROUP").platform).toBe("PC");
      expect(parseReleaseMetadata("God.of.War.PS2.NTSC-GROUP").platform).toBe("PS2");
      expect(parseReleaseMetadata("God.of.War.PS2/USA-GROUP").platform).toBe("PS2");
      expect(parseReleaseMetadata("God.of.War.XPS2Y-GROUP").platform).toBeUndefined();
      expect(parseReleaseMetadata("Game.PSX-GROUP").platform).toBe("PS1");
      expect(parseReleaseMetadata("Game.NGC-GROUP").platform).toBe("GameCube");
      expect(parseReleaseMetadata("Game.X360-GROUP").platform).toBe("Xbox 360");
      expect(parseReleaseMetadata("Game-Xbox-Series-X-GROUP").platform).toBe("Xbox Series");
      expect(parseReleaseMetadata("Game-PlayStation-5-GROUP").platform).toBe("PS5");
      expect(parseReleaseMetadata("Game.DC-GROUP").platform).toBe("Dreamcast");
    });

    it("reads Super Famicom as SNES and Famicom as NES", () => {
      expect(parseReleaseMetadata("Super Mario World (Super Famicom)").platform).toBe("SNES");
      expect(parseReleaseMetadata("Game.Super.Famicom-GROUP").platform).toBe("SNES");
      expect(parseReleaseMetadata("Game.Famicom-GROUP").platform).toBe("NES");
    });

    it("reads Switch 2 releases as Switch 2, not Switch", () => {
      expect(parseReleaseMetadata("Game.Nintendo.Switch.2-GROUP").platform).toBe("Switch 2");
      expect(parseReleaseMetadata("Game Switch 2 NSP-GROUP").platform).toBe("Switch 2");
      expect(parseReleaseMetadata("Game Switch2 NSP-GROUP").platform).toBe("Switch 2");
      expect(cleanReleaseName("Game.NintendoSwitch2.NSP-GROUP")).toBe("Game");
      expect(cleanReleaseName("Game.N64-GROUP")).toBe("Game");
      expect(cleanReleaseName("Game.Nintendo.64-GROUP")).toBe("Game");
      expect(cleanReleaseName("The Legend of Zelda Ocarina of Time Switch 2 NSP")).toBe(
        "The Legend of Zelda Ocarina of Time"
      );
      expect(parseReleaseMetadata("Game.Switch.NSP-GROUP").platform).toBe("Switch");
      expect(parseReleaseMetadata("Game.NSW-GROUP").platform).toBe("Switch");
      expect(parseReleaseMetadata("Game.Switch.2024-GROUP").platform).toBe("Switch");
    });

    it("reads Switch and Switch 2 across newlines in multiline titles", () => {
      expect(parseReleaseMetadata("Game\nFoo Switch NSP").platform).toBe("Switch");
      expect(parseReleaseMetadata("Game\nFoo Switch 2 NSP").platform).toBe("Switch 2");
    });
    it("should parse Mac platform and DRM-Free tags", () => {
      const release = "Shadow.of.the.Tomb.Raider.MacOS.DRM-Free";
      const metadata = parseReleaseMetadata(release);
      expect(metadata.platform).toBe("Mac");
      expect(metadata.drm).toBe("DRM-Free");
    });
  });

  describe("target platform resolution", () => {
    it("keeps the legacy account-wide Xbox umbrella selectable", () => {
      expect(CANONICAL_PLATFORMS).toContain("Xbox");
    });

    it("resolves stable IGDB ids and names to release labels", () => {
      expect(resolveTargetPlatform(8, "PlayStation 2")).toBe("PS2");
      expect(resolveTargetPlatform(11, "Xbox")).toBe("Xbox Classic");
      expect(resolveTargetPlatform(23, "Dreamcast")).toBe("Dreamcast");
    });

    it("fails closed for mismatched, partial, or unsupported target pairs", () => {
      expect(resolveTargetPlatform(8, "PlayStation 5")).toBeNull();
      expect(resolveGamePlatformPreference({ targetPlatformId: 8 }, "PC")).toBe(
        UNSUPPORTED_TARGET_PLATFORM
      );
      expect(
        resolveGamePlatformPreference(
          { targetPlatformId: 9999, targetPlatformName: "Mystery Box" },
          "PC"
        )
      ).toBe(UNSUPPORTED_TARGET_PLATFORM);
    });

    it("uses the account fallback only when the game has no explicit target", () => {
      expect(resolveGamePlatformPreference({}, "PC")).toBe("PC");
      expect(
        resolveGamePlatformPreference(
          { targetPlatformId: 8, targetPlatformName: "PlayStation 2" },
          "PC"
        )
      ).toBe("PS2");
    });
  });

  describe("parseJsonStringArray", () => {
    it("parses a valid JSON string array", () => {
      expect(parseJsonStringArray('["a","b","c"]')).toEqual(["a", "b", "c"]);
    });

    it("returns empty array for null", () => {
      expect(parseJsonStringArray(null)).toEqual([]);
    });

    it("returns empty array for undefined", () => {
      expect(parseJsonStringArray(undefined)).toEqual([]);
    });

    it("returns empty array for empty string", () => {
      expect(parseJsonStringArray("")).toEqual([]);
    });

    it("returns empty array for invalid JSON", () => {
      expect(parseJsonStringArray("not-json")).toEqual([]);
      expect(parseJsonStringArray('["unclosed')).toEqual([]);
    });

    it("returns empty array when JSON is not an array", () => {
      expect(parseJsonStringArray('{"key":"value"}')).toEqual([]);
      expect(parseJsonStringArray('"just-a-string"')).toEqual([]);
      expect(parseJsonStringArray("42")).toEqual([]);
    });

    it("returns empty array for JSON null literal", () => {
      expect(parseJsonStringArray("null")).toEqual([]);
    });

    it("handles an empty JSON array", () => {
      expect(parseJsonStringArray("[]")).toEqual([]);
    });

    it("returns empty array when the JSON array contains non-string entries", () => {
      expect(parseJsonStringArray('["a", 1]')).toEqual([]);
      expect(parseJsonStringArray("[null]")).toEqual([]);
    });

    it("keeps whitespace-only strings in a valid string array", () => {
      expect(parseJsonStringArray('["a", " "]')).toEqual(["a", " "]);
    });
  });

  describe("matchesPlatformFilter", () => {
    describe("PC platform", () => {
      it("matches releases explicitly detected as PC", () => {
        expect(matchesPlatformFilter("PC", "PC")).toBe(true);
      });

      it("matches releases with no detected platform", () => {
        expect(matchesPlatformFilter(undefined, "PC")).toBe(true);
      });

      it("does not match non-PC platforms when PC is preferred", () => {
        expect(matchesPlatformFilter("PS5", "PC")).toBe(false);
        expect(matchesPlatformFilter("Switch", "PC")).toBe(false);
        expect(matchesPlatformFilter("Xbox", "PC")).toBe(false);
      });
    });

    describe("non-PC platforms", () => {
      it("matches when detected platform equals preferred", () => {
        expect(matchesPlatformFilter("PS5", "PS5")).toBe(true);
        expect(matchesPlatformFilter("PS4", "PS4")).toBe(true);
        expect(matchesPlatformFilter("Switch", "Switch")).toBe(true);
        expect(matchesPlatformFilter("Xbox", "Xbox")).toBe(true);
        expect(matchesPlatformFilter("Xbox Series", "Xbox Series")).toBe(true);
        // "Xbox" preference is a superset: it also matches Xbox Series releases
        expect(matchesPlatformFilter("Xbox Series", "Xbox")).toBe(true);
        expect(matchesPlatformFilter("Mac", "Mac")).toBe(true);
        expect(matchesPlatformFilter("Linux", "Linux")).toBe(true);
      });

      it("does not match different explicit platforms", () => {
        expect(matchesPlatformFilter("PS4", "PS5")).toBe(false);
        expect(matchesPlatformFilter("Xbox", "Switch")).toBe(false);
      });

      it("does not match releases with no detected platform for non-PC preferred", () => {
        expect(matchesPlatformFilter(undefined, "PS5")).toBe(false);
        expect(matchesPlatformFilter(undefined, "Switch")).toBe(false);
      });
    });
  });
});

describe("Nintendo Switch dump names", () => {
  it("drops the title id, version and extension from the cleaned name", () => {
    expect(
      cleanReleaseName("The Legend of Zelda - Tears of the Kingdom [0100F2C0115B6000][v0].nsp")
    ).toBe("The Legend of Zelda Tears of the Kingdom");
    expect(cleanReleaseName("Super Mario Odyssey [01007EF00011E000][v0].xci")).toBe(
      "Super Mario Odyssey"
    );
    expect(cleanReleaseName("Hades [0100535012974000][v1.0.2][US].nsz")).toBe("Hades");
    expect(cleanReleaseName("Celeste [010018E00C3F8000].xcz")).toBe("Celeste");
    expect(cleanReleaseName("Celeste.nsz")).toBe("Celeste");
    expect(cleanReleaseName("Chrono Trigger NSZ Edition.zip")).toContain("NSZ");
    expect(cleanReleaseName("Super Mario Odyssey [0100000000010800][v327680] (UPD).nsp")).toBe(
      "Super Mario Odyssey"
    );
  });

  it("tells a base game, its update and its DLC apart and groups them", () => {
    const base = parseSwitchTitleId("Hades [0100535012974000][v0].nsp");
    const update = parseSwitchTitleId("Hades [0100535012974800][v65536].nsp");
    const dlc = parseSwitchTitleId("Pack [0100535012975001][v0].nsp");
    expect(base).toMatchObject({ kind: "base", family: "0100535012974" });
    expect(update).toMatchObject({ kind: "update", family: "0100535012974" });
    expect(dlc).toMatchObject({ kind: "dlc", family: "0100535012974" });
    expect(parseSwitchTitleId("Hades_0100535012974800_v65536.nsp")?.kind).toBe("update");
    expect(parseSwitchTitleId("Celeste.iso")).toBeNull();
  });
});

describe("buildQueryVariants", () => {
  // real titles: possessives, colons, subtitles, edition words, roman numerals
  const corpus: [string, string[]][] = [
    [
      "Clive Barker's Hellraiser: Revival",
      ["Hellraiser: Revival", "Hellraiser Revival", "Hellraiser"],
    ],
    ["Sid Meier's Civilization VI", ["Civilization VI"]],
    ["Tom Clancy's Rainbow Six Siege", ["Rainbow Six Siege"]],
    [
      "The Witcher 3: Wild Hunt - Game of the Year Edition",
      ["The Witcher 3: Wild Hunt", "The Witcher 3"],
    ],
    ["Resident Evil 4 Remastered", ["Resident Evil 4"]],
    ["Pokémon Legends: Arceus", ["Pokémon Legends Arceus", "Pokémon Legends"]],
    ["Dark Souls III - Deluxe Edition", ["Dark Souls III"]],
  ];

  it.each(corpus)("%s", (title, expected) => {
    const variants = buildQueryVariants(title);
    for (const wanted of expected) expect(variants).toContain(wanted);
  });

  it("puts the least lossy variant first", () => {
    expect(buildQueryVariants("Clive Barker's Hellraiser: Revival")[0]).toBe("Hellraiser: Revival");
  });

  it("reaches the subtitle variant within the first three", () => {
    expect(buildQueryVariants("Clive Barker's Hellraiser: Revival").slice(0, 3)).toContain(
      "Hellraiser"
    );
    expect(buildQueryVariants("The Elder Scrolls V: Skyrim Special Edition").slice(0, 3)).toContain(
      "The Elder Scrolls V"
    );
  });

  it("keeps edition-like endings of ordinary words", () => {
    expect(buildQueryVariants("Pokemon HeartGold")).toEqual([]);
    expect(strictMatchTitle("Pokemon HeartGold")).toBe("Pokemon HeartGold");
    // adjectives that can belong to the title only count with "edition"
    expect(strictMatchTitle("Pokemon Gold")).toBe("Pokemon Gold");
    expect(strictMatchTitle("Persona 5 Royal")).toBe("Persona 5 Royal");
    expect(strictMatchTitle("Pokemon Gold Edition")).toBe("Pokemon");
  });

  it("keeps a single possessive word: it is the title", () => {
    expect(buildQueryVariants("Baldur's Gate 3")).toEqual(["Baldurs Gate 3"]);
    expect(buildQueryVariants("Assassin's Creed Odyssey")).not.toContain("Creed Odyssey");
  });

  it("has nothing to offer for a plain title", () => {
    expect(buildQueryVariants("Cyberpunk 2077")).toEqual([]);
    expect(buildQueryVariants("Hades II")).toEqual([]);
    expect(buildQueryVariants("  ")).toEqual([]);
  });

  it("never returns the original title or a duplicate", () => {
    for (const [title] of corpus) {
      const variants = buildQueryVariants(title);
      expect(variants).not.toContain(title);
      expect(new Set(variants.map((v) => v.toLowerCase())).size).toBe(variants.length);
    }
  });

  it("does not turn a variant into a sequel match", () => {
    // "Hellraiser" is the loosest variant; a sequel number after it must still be refused
    expect(releaseMatchesGame("Hellraiser.2.PROPER-GRP", "Hellraiser")).toBe(false);
    expect(releaseMatchesGame("Hellraiser.Revival-GRP", "Hellraiser: Revival")).toBe(true);
    expect(releaseMatchesGame("Hellraiser.Revival-GRP", "Hellraiser")).toBe(true);
  });
});

describe("strictMatchTitle", () => {
  it("does not offer a one-word remainder as a query variant", () => {
    expect(buildQueryVariants("Little King's Story")).not.toContain("Story");
    expect(buildQueryVariants("Little King's Story")).toContain("Little Kings Story");
  });

  it("keeps a possessive prefix when stripping it would leave a single word", () => {
    expect(strictMatchTitle("Little King's Story")).toBe("Little King's Story");
    expect(
      releaseMatchesGame("Little.Kings.Story-GOG", strictMatchTitle("Little King's Story"))
    ).toBe(true);
  });

  it("drops the possessive prefix and edition words but keeps the subtitle", () => {
    expect(strictMatchTitle("Clive Barker's Hellraiser: Revival")).toBe("Hellraiser: Revival");
    expect(strictMatchTitle("The Witcher 3: Wild Hunt - Game of the Year Edition")).toBe(
      "The Witcher 3: Wild Hunt"
    );
    expect(strictMatchTitle("Cyberpunk 2077")).toBe("Cyberpunk 2077");
  });

  it("does not take another game of the series for the wanted one", () => {
    const strict = strictMatchTitle("Clive Barker's Hellraiser: Revival");
    expect(releaseMatchesGame("Hellraiser.Revival-GRP", strict)).toBe(true);
    expect(releaseMatchesGame("Hellraiser.Inferno-GRP", strict)).toBe(false);
  });
});

describe("parseFolderHints", () => {
  it("reads a bracketed release year", () => {
    expect(parseFolderHints("Celeste (2018)")).toEqual({ year: 2018 });
    expect(parseFolderHints("Just Cause 2 [2010]")).toEqual({ year: 2010 });
  });

  it("ignores a bare year and a year outside the game era", () => {
    expect(parseFolderHints("Game.Name.2023.1080p")).toEqual({});
    expect(parseFolderHints("Game (1850)")).toEqual({});
  });

  it("reads IGDB and Steam id tags", () => {
    expect(parseFolderHints("Portal {igdb-71}")).toEqual({ igdbId: 71 });
    expect(parseFolderHints("Portal [steam-400] (2007)")).toEqual({ steamAppId: 400, year: 2007 });
    expect(parseFolderHints("Portal (IGDB=71)")).toEqual({ igdbId: 71 });
  });

  it("does not mistake an id tag number for a year", () => {
    expect(parseFolderHints("Game {igdb-2018}")).toEqual({ igdbId: 2018 });
  });

  it("keeps id tags out of the cleaned title", () => {
    expect(cleanReleaseName("Portal 2 {igdb-72} (2011)")).toBe("Portal 2");
    expect(cleanReleaseName("hl2 [steam-220]")).toBe("hl2");
  });
});
