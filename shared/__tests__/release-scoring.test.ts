import { describe, expect, it } from "vitest";
import {
  BUILT_IN_RULES,
  classifyIndexerCategories,
  classifyTitleMatch,
  compileCustomFormats,
  DEFAULT_RELEASE_PROFILE,
  evaluateRelease,
  evaluateReleases,
  MAX_FORMAT_REGEX_LENGTH,
  validateFormatSpec,
  type CustomFormat,
  type ReleaseInput,
  type ReleaseProfile,
  type TitleMatch,
} from "../release-scoring.js";

import { RIGHT_GAME_CASES, WRONG_GAME_CASES } from "./fixtures/game-match-cases.js";
const torrent = (title: string, extra: Partial<ReleaseInput> = {}): ReleaseInput => ({
  title,
  downloadType: "torrent",
  ...extra,
});

const profile = (overrides: Partial<ReleaseProfile> = {}): ReleaseProfile => ({
  ...DEFAULT_RELEASE_PROFILE,
  ...overrides,
});

describe("classifyTitleMatch", () => {
  it.each<[string, string, TitleMatch]>([
    // the game itself, its editions, versions and sources
    ["Dishonored-CODEX", "Dishonored", "exact"],
    ["Dishonored.Definitive.Edition-GOG", "Dishonored", "exact"],
    ["Hades.v1.38290-GOG", "Hades", "exact"],
    ["DOOM.2016-CODEX", "DOOM", "exact"],
    ["Prey.Digital.Deluxe-CODEX", "Prey", "exact"],
    ["Fallout.76-P2P", "Fallout 76", "exact"],
    ["Elden Ring [FitGirl Repack]", "Elden Ring", "exact"],
    ["Stardew Valley v1.6.9 MULTi12 [DODI Repack]", "Stardew Valley", "exact"],
    ["Dishonored.Update.2-CODEX", "Dishonored", "exact"],
    // tracker topic titles, with their tags in brackets
    [
      "[DL] Nivalis Nights [P] [RUS + ENG + 9 / ENG] (2026, Adventure) (1.1.0071) [Portable]",
      "Nivalis Nights",
      "exact",
    ],
    ["[DL] Аид / Hades [P] [RUS + ENG] (2020, Action) (1.0.1) [Portable]", "Hades", "exact"],
    ["[DL] Hades II [P] [RUS + ENG] (2025, Action) (1.0) [Portable]", "Hades", "sequel"],
    ["[DL] DOOM Eternal [P] [RUS + ENG] (2020, Action) (1.0) [Portable]", "DOOM", "spinoff"],
    // spelling differences between IGDB titles and release names
    ["STALKER.Shadow.of.Chernobyl-GOG", "S.T.A.L.K.E.R.: Shadow of Chernobyl", "exact"],
    ["[PC] S.T.A.L.K.E.R.Shadow.of.Chernobyl-GOG", "S.T.A.L.K.E.R.: Shadow of Chernobyl", "exact"],
    ["Tom.Clancys.Rainbow.Six.Siege-CODEX", "Tom Clancy's Rainbow Six Siege", "exact"],
    ["Tales.And.Tactics-TENOKE", "Tales & Tactics", "exact"],
    ["Witcher.3.Wild.Hunt-GOG", "The Witcher 3", "contains"],
    // numbered titles followed by their subtitle or DLC name
    ["Cyberpunk.2077.Phantom.Liberty-RUNE", "Cyberpunk 2077", "contains"],
    // other games in the same series
    ["Dishonored.2-CODEX", "Dishonored", "sequel"],
    ["Hades.II.v1.0-RUNE", "Hades", "sequel"],
    ["Hades.II.2.0-RUNE", "Hades", "sequel"],
    ["The.Witcher.3-GOG", "The Witcher", "sequel"],
    ["Dishonored.Death.of.the.Outsider-CODEX", "Dishonored", "spinoff"],
    ["DOOM.Eternal-CODEX", "DOOM", "spinoff"],
    ["Squid.Game-CODEX", "Squid", "spinoff"],
    ["Sons.of.the.Forest-CODEX", "The Forest", "spinoff"],
    ["Final.Fantasy-CODEX", "Fantasy", "spinoff"],
    ["DLC.Quest-CODEX", "Quest", "spinoff"],
    ["[PC] Dishonored-CODEX", "Dishonored", "exact"],
    ["Assassin.s.Creed.II-CODEX", "Assassin's Creed II", "exact"],
    ["Pac-Man.256-CODEX", "Pac-Man", "spinoff"],
    ["Pac-Man.2014-CODEX", "Pac-Man", "exact"],
    ["Pac-Man.v1.0.5-CODEX", "Pac-Man", "exact"],
    ["Pac-Man.Update.256-CODEX", "Pac-Man", "exact"],
    ["Squid.Game.of.the.Year.Edition-CODEX", "Squid", "exact"],
    ["DOOM-Eternal", "DOOM", "ambiguous"],
    ["DOOM-ETERNAL", "DOOM", "ambiguous"],
    ["Final.Fantasy-Tactics", "Final Fantasy", "ambiguous"],
    ["Final Fantasy-TACTICS", "Final Fantasy", "ambiguous"],
    // issue #1391: unknown PS4 groups stay ambiguous, a region word is not a subtitle
    ["Bloodborne.PS4-DUPLEX", "Bloodborne", "ambiguous"],
    ["Bloodborne.Game.of.the.Year.Edition.PS4-PRELUDE", "Bloodborne", "ambiguous"],
    ["Bloodborne.PS4-LevelUp", "Bloodborne", "ambiguous"],
    ["Bloodborne.PS4-RUNE", "Bloodborne", "exact"],
    ["Bloodborne.EUR.PS4-RUNE", "Bloodborne", "exact"],
    ["Bloodborne.EUR.PS4-TCD", "Bloodborne", "ambiguous"],
    ["Bloodborne.USA.PS4-RUNE", "Bloodborne", "exact"],
    ["Hades [II]", "Hades", "sequel"],
    ["Hades [II] [rarbg]", "Hades", "sequel"],
    ["Dishonored [2]", "Dishonored", "sequel"],
    ["Dishonored [2]", "Dishonored 2", "exact"],
    ["英雄伝説-GOG", "英雄伝説", "exact"],
    ["英雄伝説.II-GOG", "英雄伝説", "sequel"],
    ["Pokemon.Legends-GOG", "Pokémon Legends", "exact"],
    ["Dishonored-CODEX [rarbg]", "Dishonored", "exact"],
    ["Dishonored-CODEX [1337x.to]", "Dishonored", "exact"],
    ["DOOM [Eternal]", "DOOM", "spinoff"],
    ["DOOM-CODEX", "DOOM", "exact"],
    ["Hades-FitGirl", "Hades", "exact"],
    ["Hades-Razor1911", "Hades", "exact"],
    ["Elden.Ring.Shadow.of.the.Erdtree-RUNE", "Elden Ring", "spinoff"],
    // not the game
    ["F1.23-RUNE", "F1 24", "mismatch"],
    ["Fabletown-CODEX", "Fable", "mismatch"],
    ["Totally.Unrelated-CODEX", "Dishonored", "mismatch"],
  ])("%s for %s is %s", (release, game, expected) => {
    expect(classifyTitleMatch(release, game)).toBe(expected);
  });

  it("keeps the best match across alternative titles", () => {
    expect(classifyTitleMatch("Witcher.3.Wild.Hunt-GOG", "The Witcher 3", [])).toBe("contains");
    expect(
      classifyTitleMatch("Witcher.3.Wild.Hunt-GOG", "The Witcher 3", ["The Witcher 3: Wild Hunt"])
    ).toBe("exact");
  });

  it("is a mismatch for an empty title", () => {
    expect(classifyTitleMatch("Dishonored-CODEX", "")).toBe("mismatch");
    expect(classifyTitleMatch("", "Dishonored")).toBe("mismatch");
  });
});

describe("classifyIndexerCategories", () => {
  it.each<[string[] | undefined, string]>([
    [["4050"], "game"],
    [["4000"], "game"],
    [["1000"], "game"],
    [["1180"], "game"],
    [["2000", "4050"], "game"],
    [["2040"], "non_game"],
    [["3010", "5030"], "non_game"],
    [["8000"], "unknown"],
    [["100045"], "unknown"],
    [["4010"], "unknown"],
    [["2000", "8000"], "unknown"],
    [["abc"], "unknown"],
    [[], "unknown"],
    [undefined, "unknown"],
  ])("%j is %s", (categories, expected) => {
    expect(classifyIndexerCategories(categories)).toBe(expected);
  });
});

describe("evaluateRelease built-in rules", () => {
  const ctx = { gameTitle: "Dishonored" };

  it("scores an exact scene release in a game category", () => {
    const result = evaluateRelease(torrent("Dishonored-CODEX", { category: ["4050"] }), ctx);
    expect(result.accepted).toBe(true);
    expect(result.titleMatch).toBe("exact");
    expect(result.category).toBe("main");
    expect(result.lines.map((l) => l.ruleId)).toEqual([
      "title_exact",
      "category_game",
      "scene_release",
    ]);
    expect(result.score).toBe(155);
  });

  it("does not count store or repacker suffixes as scene groups", () => {
    const gog = evaluateRelease(torrent("Dishonored-GOG"), ctx);
    expect(gog.lines.map((l) => l.ruleId)).toEqual(["title_exact", "storefront_source"]);
    const fitgirl = evaluateRelease(torrent("Dishonored-FitGirl"), ctx);
    expect(fitgirl.lines.map((l) => l.ruleId)).toEqual(["title_exact", "repack"]);
  });

  it("scores a DODI repack above an anonymous upload, with no size cap", () => {
    const dodi = evaluateRelease(
      torrent("Dishonored (v1.145 + MULTi9) [DODI Repack]", { size: 120 * 1024 ** 3 }),
      ctx
    );
    expect(dodi.accepted).toBe(true);
    expect(dodi.lines.map((l) => l.ruleId)).toContain("repack");
    const anon = evaluateRelease(torrent("Dishonored", { size: 120 * 1024 ** 3 }), ctx);
    expect(dodi.score).toBeGreaterThan(anon.score);
  });

  it("rejects sequels and mismatches", () => {
    const sequel = evaluateRelease(torrent("Dishonored.2-CODEX"), ctx);
    expect(sequel.accepted).toBe(false);
    expect(sequel.rejections).toContainEqual({ code: "title_sequel" });

    const other = evaluateRelease(torrent("Prey-CODEX"), ctx);
    expect(other.accepted).toBe(false);
    expect(other.rejections).toContainEqual({ code: "title_mismatch" });
  });

  it.each([
    ["Hades [II]", "Hades"],
    ["Dishonored [2]", "Dishonored"],
  ])("keeps the locked sequel rejection for %s", (title, gameTitle) => {
    const result = evaluateRelease(torrent(title), { gameTitle }, profile({ minScore: -2000 }));
    expect(result.titleMatch).toBe("sequel");
    expect(result.accepted).toBe(false);
    expect(result.rejections).toContainEqual({ code: "title_sequel" });
  });

  it.each([
    ["DOOM-ETERNAL", "DOOM"],
    ["Final.Fantasy-Tactics", "Final Fantasy"],
    ["Final.Fantasy-TACTICS", "Final Fantasy"],
    ["Dishonored-Mystery123", "Dishonored"],
  ])("does not score a distinguishing suffix in %s as a scene group", (title, gameTitle) => {
    const result = evaluateRelease(torrent(title), { gameTitle });
    expect(result.titleMatch).toBe("ambiguous");
    expect(result.score).toBe(0);
    expect(result.lines.some((line) => line.ruleId === "scene_release")).toBe(false);
  });

  it("penalizes a spinoff below the default minimum score, without a hard rejection", () => {
    const spinoff = torrent("Dishonored.Death.of.the.Outsider-CODEX");
    const result = evaluateRelease(spinoff, ctx);
    expect(result.lines.find((l) => l.ruleId === "title_spinoff")?.points).toBe(-150);
    expect(result.rejections).toEqual([{ code: "below_min_score", detail: "-130" }]);
    expect(evaluateRelease(spinoff, ctx, profile({ minScore: -200 })).accepted).toBe(true);
  });

  it("keeps a spinoff below the minimum score even with every bonus stacked", () => {
    const stacked = evaluateRelease(
      torrent("DOOM.Eternal.NSW.Repack-VENOM", { category: ["1000"] }),
      { gameTitle: "DOOM", platform: "Switch" }
    );
    expect(stacked.titleMatch).toBe("spinoff");
    expect(stacked.accepted).toBe(false);
    expect(stacked.rejections.map((r) => r.code)).toEqual(["below_min_score"]);
  });

  it("rejects non-game categories but not unknown ones", () => {
    const movie = evaluateRelease(torrent("Dishonored-CODEX", { category: ["2040"] }), ctx);
    expect(movie.rejections).toContainEqual({ code: "non_game_category" });
    const other = evaluateRelease(torrent("Dishonored-CODEX", { category: ["8000"] }), ctx);
    expect(other.accepted).toBe(true);
  });

  it("rejects video, music and book releases", () => {
    const result = evaluateRelease(torrent("Dishonored.Gameplay.1080p.x264-GRP"), ctx);
    expect(result.rejections).toContainEqual({ code: "non_game_media" });
    for (const media of [
      "Dishonored_1080p_x264-GRP",
      "Dishonored.Soundtrack-FLT",
      "Dishonored.OST-GRP",
      "Dishonored.Artbook-CODEX",
    ]) {
      expect(evaluateRelease(torrent(media), ctx).rejections).toContainEqual({
        code: "non_game_media",
      });
    }
    // a soundtrack bundled with the game is not a music release
    const bundled = evaluateRelease(torrent("Dishonored.Deluxe.Edition.incl.OST-GOG"), ctx);
    expect(bundled.rejections.map((r) => r.code)).not.toContain("non_game_media");
  });

  it.each([
    "incl.Soundtrack.and.Artbook",
    "including.OST.and.Artbook",
    "with.OST.plus.Artbook",
    "incl.Update.3.and.OST",
  ])("accepts a game bundled with %s", (extras) => {
    const result = evaluateRelease(torrent(`Dishonored.Deluxe.Edition.${extras}-GOG`), ctx);
    expect(result.titleMatch).toBe("exact");
    expect(result.accepted).toBe(true);
    expect(result.rejections.map((r) => r.code)).not.toContain("non_game_media");
  });

  it("still rejects a standalone soundtrack that itself includes an artbook", () => {
    const result = evaluateRelease(torrent("Dishonored.Soundtrack.incl.Artbook-GOG"), ctx);
    expect(result.rejections).toContainEqual({ code: "non_game_media" });
  });

  it("checks the platform when one is wanted", () => {
    const switchCtx = { gameTitle: "Hades", platform: "Switch" };
    const nsw = evaluateRelease(torrent("Hades.NSW-VENOM"), switchCtx);
    expect(nsw.accepted).toBe(true);
    expect(nsw.lines.map((l) => l.ruleId)).toContain("platform_match");

    const pc = evaluateRelease(torrent("Hades-CODEX"), switchCtx);
    expect(pc.rejections).toContainEqual({ code: "wrong_platform" });

    // PC releases usually carry no platform marker
    const unmarked = evaluateRelease(torrent("Hades-CODEX"), {
      gameTitle: "Hades",
      platform: "PC",
    });
    expect(unmarked.accepted).toBe(true);
  });

  it("scores the group title matching validated, ignoring trailing tags", () => {
    const eternal = evaluateRelease(torrent("DOOM-Eternal"), { gameTitle: "DOOM" });
    expect(eternal.lines.some((l) => l.ruleId === "scene_release")).toBe(false);
    const tagged = evaluateRelease(torrent("Dishonored-CODEX [rarbg]"), ctx);
    expect(tagged.lines.some((l) => l.ruleId === "scene_release")).toBe(true);
  });

  it("gives repackers the repack bonus but not the scene one", () => {
    const xatab = evaluateRelease(torrent("Dishonored-Xatab"), ctx);
    expect(xatab.lines.map((l) => l.ruleId)).toContain("repack");
    expect(xatab.lines.map((l) => l.ruleId)).not.toContain("scene_release");
  });

  it("rejects executables and disguised files", () => {
    expect(evaluateRelease(torrent("Dishonored.exe"), ctx).rejections).toContainEqual({
      code: "risky_file",
    });
    expect(evaluateRelease(torrent("Dishonored.mkv.exe"), ctx).rejections).toContainEqual({
      code: "risky_file",
    });
    expect(evaluateRelease(torrent("Dishonored.exe-CODEX"), ctx).rejections).toContainEqual({
      code: "risky_file",
    });
    for (const tagged of [
      "Dishonored.exe-CODEX[rarbg]",
      "Dishonored.exe-CODEX [rarbg] [eztv]",
      "Dishonored [setup.exe]",
      "Dishonored-CODEX [setup.exe] [rarbg]",
      "Dishonored.exe.MULTi8-CODEX",
      "Dishonored setup.msi CODEX",
      "Dishonored.cmd.MULTi8-CODEX",
      "Dishonored.[setup.exe]-CODEX",
      "Dishonored.(setup.js)-CODEX",
      "Dishonored.sh-CODEX",
      "Dishonored.[setup.ps1]-CODEX",
      "Dishonored.setup.ps1-CODEX",
      "Dishonored.setup.ps1.MULTi8-CODEX",
      "Dishonored.install.sh.MULTi8-CODEX",
    ]) {
      expect(evaluateRelease(torrent(tagged), ctx).rejections).toContainEqual({
        code: "risky_file",
      });
    }
    expect(evaluateRelease(torrent("Dishonored-CODEX"), ctx).accepted).toBe(true);
    expect(evaluateRelease(torrent("Dishonored-CODEX[rarbg]"), ctx).accepted).toBe(true);
  });

  it("keeps site-name tags but catches a COM file behind a media extension", () => {
    for (const title of ["Dishonored-CODEX [www.site.com]", "Dishonored-CODEX [site.com]"]) {
      expect(evaluateRelease(torrent(title), ctx).rejections).not.toContainEqual({
        code: "risky_file",
      });
    }
    expect(evaluateRelease(torrent("Dishonored.mkv.com"), ctx).rejections).toContainEqual({
      code: "risky_file",
    });
  });

  it.each(["PROPHET", "DOGE", "SiMPLEX", "ANOMALY", "I_KnoW"])(
    "recognizes established group %s",
    (group) => {
      const result = evaluateRelease(torrent(`Dishonored-${group}`), ctx);
      expect(result.titleMatch).toBe("exact");
      expect(result.accepted).toBe(true);
    }
  );

  it.each(["Final.Fantasy.VII.PS1.USA-CODEX", "Final.Fantasy.VII.PS1-CODEX"])(
    "does not mistake the PS1 platform for a payload: %s",
    (title) => {
      const result = evaluateRelease(torrent(title), {
        gameTitle: "Final Fantasy VII",
        platform: "PS1",
      });
      expect(result.rejections).not.toContainEqual({ code: "risky_file" });
    }
  );

  it("still rejects a terminal PowerShell file extension", () => {
    expect(
      evaluateRelease(torrent("Dishonored.ps1"), ctx, profile({ minScore: -2000 })).rejections
    ).toContainEqual({ code: "risky_file" });
  });

  it("penalizes a size far from the expected one", () => {
    const sized = { gameTitle: "Dishonored", expectedSizeBytes: 10_000_000_000 };
    const tiny = evaluateRelease(torrent("Dishonored-CODEX", { size: 1_000_000_000 }), sized);
    expect(tiny.lines.map((l) => l.ruleId)).toContain("size_mismatch");
    const close = evaluateRelease(torrent("Dishonored-CODEX", { size: 9_000_000_000 }), sized);
    expect(close.lines.map((l) => l.ruleId)).not.toContain("size_mismatch");
  });

  it.each([
    "Dishonored.js.MULTi8-CODEX",
    "Dishonored.js.MULTi8-CODEX [rarbg]",
    "Dishonored [setup.js.MULTi8]",
    "Dishonored.[setup.exe]-CODEX",
  ])("keeps script payloads rejected even with a permissive profile: %s", (title) => {
    const result = evaluateRelease(torrent(title), ctx, profile({ minScore: -2000 }));
    expect(result.accepted).toBe(false);
    expect(result.rejections).toContainEqual({ code: "risky_file" });
  });

  it("applies built-in overrides, except disabling a locked rule", () => {
    const tuned = profile({
      builtInOverrides: {
        scene_release: { enabled: false },
        title_exact: { points: 10 },
        title_sequel: { enabled: false },
      },
    });
    const exact = evaluateRelease(torrent("Dishonored-CODEX"), ctx, tuned);
    expect(exact.lines).toEqual([
      { ruleId: "title_exact", label: "Title matches the game", points: 10 },
    ]);
    const sequel = evaluateRelease(torrent("Dishonored.2-CODEX"), ctx, tuned);
    expect(sequel.rejections).toContainEqual({ code: "title_sequel" });
  });

  it("gives every built-in rule a unique id", () => {
    const ids = BUILT_IN_RULES.map((rule) => rule.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("evaluateRelease profile checks", () => {
  const ctx = { gameTitle: "Dishonored" };

  it("needs at least one required term and no ignored term", () => {
    const strict = profile({ requiredTerms: ["GOG", "DRM Free"], ignoredTerms: ["crack only"] });
    expect(evaluateRelease(torrent("Dishonored-GOG"), ctx, strict).accepted).toBe(true);
    expect(evaluateRelease(torrent("Dishonored.DRM-Free-CODEX"), ctx, strict).accepted).toBe(true);
    expect(evaluateRelease(torrent("Dishonored-CODEX"), ctx, strict).rejections).toContainEqual({
      code: "required_term_missing",
      detail: "GOG, DRM Free",
    });
    expect(
      evaluateRelease(torrent("Dishonored.Crack.Only-GOG"), ctx, strict).rejections
    ).toContainEqual({ code: "ignored_term", detail: "crack only" });
  });

  it("matches plain terms as whole words", () => {
    const noCrack = profile({ ignoredTerms: ["crack"], minScore: -1000 });
    const crackdown: ReleaseInput = { title: "Crackdown-CODEX", downloadType: "torrent" };
    expect(evaluateRelease(crackdown, { gameTitle: "Crackdown" }, noCrack).accepted).toBe(true);
    expect(
      evaluateRelease(torrent("Dishonored [Crack]-GRP"), ctx, noCrack).rejections
    ).toContainEqual({ code: "ignored_term", detail: "crack" });
  });

  it("matches terms in any script and without accents", () => {
    const japanese = profile({ requiredTerms: ["日本語"], minScore: -1000 });
    expect(evaluateRelease(torrent("Dishonored-CODEX"), ctx, japanese).accepted).toBe(false);
    expect(evaluateRelease(torrent("Dishonored.日本語-CODEX"), ctx, japanese).accepted).toBe(true);
    const french = profile({ requiredTerms: ["Français"], minScore: -1000 });
    expect(evaluateRelease(torrent("Dishonored.FRANCAIS-CODEX"), ctx, french).accepted).toBe(true);
  });

  it("reads /pattern/ terms as regexes", () => {
    const regexTerms = profile({ requiredTerms: ["/multi\\d+/"], ignoredTerms: ["/^\\[.*\\]/"] });
    expect(evaluateRelease(torrent("Dishonored.MULTi8-GOG"), ctx, regexTerms).accepted).toBe(true);
    expect(evaluateRelease(torrent("Dishonored.MULTi-GOG"), ctx, regexTerms).accepted).toBe(false);
    expect(
      evaluateRelease(torrent("[Tag] Dishonored MULTi8"), ctx, regexTerms).rejections
    ).toContainEqual({ code: "ignored_term", detail: "/^\\[.*\\]/" });
    // an invalid regex is read as plain text
    const broken = profile({ requiredTerms: ["/(unclosed/"] });
    expect(evaluateRelease(torrent("Dishonored-GOG"), ctx, broken).accepted).toBe(false);
  });

  it("rejects torrents under the seeder minimum, never usenet", () => {
    const seeded = profile({ minSeeders: 5 });
    expect(
      evaluateRelease(torrent("Dishonored-CODEX", { seeders: 2 }), ctx, seeded).rejections
    ).toContainEqual({ code: "min_seeders", detail: "2", temporary: true });
    expect(evaluateRelease(torrent("Dishonored-CODEX", { seeders: 5 }), ctx, seeded).accepted).toBe(
      true
    );
    const nzb: ReleaseInput = { title: "Dishonored-CODEX", downloadType: "usenet" };
    expect(evaluateRelease(nzb, ctx, seeded).accepted).toBe(true);
  });

  it("treats a missing seeder count as unknown, but a reported 0 as 0", () => {
    const seeded = profile({ minSeeders: 5 });
    // sources like FitGirl report no seeder count at all
    expect(evaluateRelease(torrent("Dishonored-CODEX"), ctx, seeded).accepted).toBe(true);
    expect(
      evaluateRelease(torrent("Dishonored-CODEX", { seeders: 0 }), ctx, seeded).rejections
    ).toContainEqual({ code: "min_seeders", detail: "0", temporary: true });
  });

  it("rejects releases over the size limit", () => {
    const capped = profile({ maxSizeBytes: 1000 });
    expect(
      evaluateRelease(torrent("Dishonored-CODEX", { size: 2000 }), ctx, capped).rejections
    ).toContainEqual({ code: "max_size", detail: "2000" });
    expect(evaluateRelease(torrent("Dishonored-CODEX"), ctx, capped).accepted).toBe(true);
  });

  it("rejects releases under the minimum score", () => {
    const demanding = profile({ minScore: 150 });
    const result = evaluateRelease(torrent("Dishonored-GOG"), ctx, demanding);
    expect(result.score).toBe(115);
    expect(result.rejections).toContainEqual({ code: "below_min_score", detail: "115" });
  });
});

describe("custom formats", () => {
  const ctx = { gameTitle: "Dishonored" };
  const format = (overrides: Partial<CustomFormat>): CustomFormat => ({
    id: "f1",
    name: "Format",
    specs: [],
    score: 0,
    hardReject: false,
    enabled: true,
    ...overrides,
  });

  it("preserves an unknown suffix for group custom formats without awarding title or scene bonuses", () => {
    const result = evaluateRelease(
      torrent("Dishonored-NewGroup123"),
      ctx,
      DEFAULT_RELEASE_PROFILE,
      compileCustomFormats([
        format({ score: 25, specs: [{ field: "group", mode: "exact", value: "NewGroup123" }] }),
      ])
    );
    expect(result.titleMatch).toBe("ambiguous");
    expect(result.score).toBe(25);
    expect(result.matchedFormats).toEqual(["f1"]);
    expect(result.lines.map((line) => line.ruleId)).toEqual(["cf:f1"]);
  });

  it("does not read an indexer tag on an ungrouped release as a release group", () => {
    const anyGroup = format({
      score: 50,
      specs: [{ field: "group", mode: "regex", value: ".+" }],
    });
    const [result] = evaluateReleases(
      [torrent("Dishonored [rarbg]")],
      ctx,
      DEFAULT_RELEASE_PROFILE,
      [anyGroup]
    );
    expect(result?.evaluation.matchedFormats).toEqual([]);
  });

  it("adds the score of a matching format", () => {
    const preferGog = format({
      name: "GOG",
      score: 50,
      specs: [{ field: "group", mode: "exact", value: "gog" }],
    });
    const [best, other] = evaluateReleases(
      [torrent("Dishonored-CODEX"), torrent("Dishonored-GOG")],
      ctx,
      DEFAULT_RELEASE_PROFILE,
      [preferGog]
    );
    expect(best?.item.title).toBe("Dishonored-GOG");
    expect(best?.evaluation.matchedFormats).toEqual(["f1"]);
    expect(best?.evaluation.lines).toContainEqual({ ruleId: "cf:f1", label: "GOG", points: 50 });
    expect(other?.evaluation.matchedFormats).toEqual([]);
  });

  it("accepts any spec on the same field, unless marked required", () => {
    const either = format({
      specs: [
        { field: "group", mode: "exact", value: "CODEX" },
        { field: "group", mode: "exact", value: "GOG" },
      ],
      score: 10,
    });
    const both = format({
      id: "f2",
      specs: [
        { field: "title", mode: "contains", value: "dishonored" },
        { field: "group", mode: "exact", value: "GOG" },
      ],
      score: 1,
    });
    const run = (title: string) =>
      evaluateReleases([torrent(title)], ctx, DEFAULT_RELEASE_PROFILE, [either, both])[0]
        ?.evaluation.matchedFormats;
    expect(run("Dishonored-CODEX")).toEqual(["f1"]);
    expect(run("Dishonored-GOG")).toEqual(["f1", "f2"]);
    expect(run("Dishonored-RUNE")).toEqual([]);
  });

  it("uses the profile's score for a format when it has one", () => {
    const gog = format({ specs: [{ field: "group", mode: "exact", value: "GOG" }], score: 50 });
    const result = evaluateReleases(
      [torrent("Dishonored-GOG")],
      ctx,
      profile({ formatScores: { f1: -10000 } }),
      [gog]
    );
    expect(result[0]?.evaluation.lines).toContainEqual({
      ruleId: "cf:f1",
      label: "Format",
      points: -10000,
    });
    expect(result[0]?.evaluation.accepted).toBe(false);
  });

  it("combines negated required specs into a rejection list", () => {
    // "a group that is neither CODEX nor GOG" rejects everything else
    const onlyPreferred = format({
      name: "Not a preferred group",
      hardReject: true,
      specs: [
        { field: "group", mode: "exact", value: "CODEX", negate: true, required: true },
        { field: "group", mode: "exact", value: "GOG", negate: true, required: true },
      ],
    });
    const compiled = compileCustomFormats([onlyPreferred]);
    const run = (title: string) =>
      evaluateRelease(torrent(title), ctx, DEFAULT_RELEASE_PROFILE, compiled);
    expect(run("Dishonored-CODEX").accepted).toBe(true);
    expect(run("Dishonored-GOG").accepted).toBe(true);
    expect(run("Dishonored-RUNE").rejections).toContainEqual({
      code: "custom_format_reject",
      detail: "Not a preferred group",
    });
  });

  it("matches a group written with dots or spaces by its whole name", () => {
    const rgMechanics = format({
      specs: [{ field: "group", mode: "exact", value: "R.G. Mechanics" }],
    });
    const compiled = compileCustomFormats([rgMechanics]);
    const run = (title: string) =>
      evaluateRelease(torrent(title), ctx, DEFAULT_RELEASE_PROFILE, compiled).matchedFormats;
    expect(run("Dishonored-R.G. Mechanics")).toEqual(["f1"]);
    expect(run("Dishonored-RUNE")).toEqual([]);
  });

  it("matches title, uploader, category, protocol and indexer fields", () => {
    const item = torrent("Dishonored.MULTi8-CODEX", {
      poster: "uploader@example.com",
      category: ["4050"],
      indexerName: "My Indexer",
    });
    const cases: CustomFormat["specs"][] = [
      [{ field: "title", mode: "regex", value: "multi\\d+" }],
      [{ field: "uploader", mode: "contains", value: "uploader@" }],
      [{ field: "category", mode: "exact", value: "4050" }],
      [{ field: "protocol", mode: "exact", value: "torrent" }],
      [{ field: "indexer", mode: "exact", value: "my indexer" }],
    ];
    for (const specs of cases) {
      const result = evaluateReleases([item], ctx, DEFAULT_RELEASE_PROFILE, [
        format({ specs, score: 1 }),
      ]);
      expect(result[0]?.evaluation.matchedFormats, JSON.stringify(specs)).toEqual(["f1"]);
    }
  });

  it("treats a missing field value as not matching", () => {
    const result = evaluateReleases([torrent("Dishonored")], ctx, DEFAULT_RELEASE_PROFILE, [
      format({ specs: [{ field: "uploader", mode: "contains", value: "x" }], score: 1 }),
      format({
        id: "f2",
        specs: [{ field: "uploader", mode: "contains", value: "x", negate: true }],
        score: 1,
      }),
    ]);
    expect(result[0]?.evaluation.matchedFormats).toEqual(["f2"]);
  });

  it("skips disabled formats and reports invalid ones", () => {
    const compiled = compileCustomFormats([
      format({
        id: "off",
        enabled: false,
        specs: [{ field: "title", mode: "contains", value: "a" }],
      }),
      format({ id: "empty" }),
      format({ id: "bad", specs: [{ field: "title", mode: "regex", value: "(" }] }),
      format({ id: "ok", specs: [{ field: "title", mode: "contains", value: "a" }] }),
    ]);
    expect(compiled.formats.map((f) => f.format.id)).toEqual(["ok"]);
    expect(compiled.errors.map((e) => e.formatId)).toEqual(["empty", "bad"]);
  });

  it("validates specs", () => {
    expect(validateFormatSpec({ field: "title", mode: "contains", value: " " })).toBe(
      "Value is empty"
    );
    expect(
      validateFormatSpec({
        field: "title",
        mode: "regex",
        value: "a".repeat(MAX_FORMAT_REGEX_LENGTH + 1),
      })
    ).toMatch(/longer than/);
    expect(validateFormatSpec({ field: "title", mode: "regex", value: "[" })).not.toBeNull();
    expect(validateFormatSpec({ field: "title", mode: "regex", value: "^dis" })).toBeNull();
    expect(validateFormatSpec({ field: "title", mode: "regex", value: "(gog|steam)$" })).toBeNull();
    expect(validateFormatSpec({ field: "title", mode: "regex", value: "([+*|])+" })).toBeNull();
    expect(validateFormatSpec({ field: "title", mode: "regex", value: "((ab)c)+" })).toBeNull();
    expect(validateFormatSpec({ field: "title", mode: "regex", value: "(?:ab)+" })).toBeNull();
    expect(validateFormatSpec({ field: "title", mode: "regex", value: "\\(a+\\)+" })).toBeNull();
  });

  it.each([
    "(a+)+$",
    "(\\w*\\s?)*x",
    "(a|aa){2,}b",
    "([a-z]+\\.)+exe",
    "(dis|dish)+",
    "^(a?b?)+$",
    "^a*a*a*a*a*a*a*a*b$",
    ".*a.*a.*b",
    "\\w+\\w+\\w+x",
    `^${"(a|aa)".repeat(25)}b$`,
  ])("matches the backtracking trap %s in linear time", (value) => {
    expect(validateFormatSpec({ field: "title", mode: "regex", value })).toBeNull();
    const terms = profile({ ignoredTerms: [`/${value}/`], minScore: -1000 });
    const title = `Dishonored.${"a".repeat(5000)}!`;
    const started = Date.now();
    evaluateRelease(torrent(title), { gameTitle: "Dishonored" }, terms);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("reports syntax RE2 does not support", () => {
    expect(validateFormatSpec({ field: "title", mode: "regex", value: "(?<=a)b" })).not.toBeNull();
    expect(validateFormatSpec({ field: "title", mode: "regex", value: "(a)\\1" })).not.toBeNull();
  });

  it("keeps a plain regex usable", () => {
    expect(validateFormatSpec({ field: "title", mode: "regex", value: "multi\\d+" })).toBeNull();
  });
});

describe("evaluateReleases", () => {
  it("sorts accepted releases first, then by score, and keeps rejected ones", () => {
    const sorted = evaluateReleases(
      [
        torrent("Dishonored.2-CODEX"),
        torrent("Dishonored-GOG"),
        torrent("Dishonored-CODEX", { category: ["4050"] }),
      ],
      { gameTitle: "Dishonored" }
    );
    expect(sorted.map((r) => [r.item.title, r.evaluation.accepted])).toEqual([
      ["Dishonored-CODEX", true],
      ["Dishonored-GOG", true],
      ["Dishonored.2-CODEX", false],
    ]);
  });

  it("breaks score ties by protocol preference, indexer priority, then seeders", () => {
    const ctx = { gameTitle: "Dishonored" };
    const usenet: ReleaseInput = { title: "Dishonored-CODEX", downloadType: "usenet" };
    const preferUsenet = profile({ protocolPreference: "usenet" });
    const byProtocol = evaluateReleases([torrent("Dishonored-RUNE"), usenet], ctx, preferUsenet);
    expect(byProtocol.map((r) => r.item.title)).toEqual(["Dishonored-CODEX", "Dishonored-RUNE"]);
    expect(byProtocol[1]?.evaluation.preferredProtocol).toBe(false);
    expect(byProtocol[1]?.evaluation.accepted).toBe(true);

    const byPriority = evaluateReleases(
      [
        torrent("Dishonored-CODEX", { indexerPriority: 2, seeders: 5000 }),
        torrent("Dishonored-RUNE", { indexerPriority: 1, seeders: 5 }),
      ],
      ctx
    );
    expect(byPriority.map((r) => r.item.title)).toEqual(["Dishonored-RUNE", "Dishonored-CODEX"]);

    const bySeeders = evaluateReleases(
      [
        torrent("Dishonored-CODEX", { seeders: 900 }),
        torrent("Dishonored-RUNE", { seeders: 1000 }),
        torrent("Dishonored-TENOKE", { seeders: 950 }),
      ],
      ctx
    );
    // 1000 is a higher order of magnitude; 900 and 950 tie and keep their order
    expect(bySeeders.map((r) => r.item.title)).toEqual([
      "Dishonored-RUNE",
      "Dishonored-CODEX",
      "Dishonored-TENOKE",
    ]);
  });

  it("keeps the input order for equal scores", () => {
    const sorted = evaluateReleases([torrent("Dishonored-CODEX"), torrent("Dishonored-RUNE")], {
      gameTitle: "Dishonored",
    });
    expect(sorted.map((r) => r.item.title)).toEqual(["Dishonored-CODEX", "Dishonored-RUNE"]);
  });
});

describe("xREL PreDB", () => {
  const ctx = (xrelReleases?: { dirname: string; nukeReason?: string }[]) => ({
    gameTitle: "Dishonored",
    ...(xrelReleases ? { xrelReleases } : {}),
  });
  const title = "Dishonored.Definitive.Edition-CODEX";

  it("adds points for a release listed on xREL, whatever the separators", () => {
    const listed = evaluateRelease(torrent(title), ctx([{ dirname: title }]));
    const spaced = evaluateRelease(
      torrent("Dishonored Definitive Edition-CODEX"),
      ctx([{ dirname: title }])
    );
    const plain = evaluateRelease(torrent(title), ctx());
    expect(listed.xrel).toBe("verified");
    expect(spaced.xrel).toBe("verified");
    expect(listed.score).toBe(plain.score + 125);
    expect(listed.lines.map((line) => line.ruleId)).toContain("xrel_predb_match");
  });

  it("reports not_found without a penalty, and nothing when xREL data is absent", () => {
    const missing = evaluateRelease(torrent(title), ctx([{ dirname: "Dishonored-FLT" }]));
    const plain = evaluateRelease(torrent(title), ctx());
    expect(missing.xrel).toBe("not_found");
    expect(missing.score).toBe(plain.score);
    expect(missing.accepted).toBe(true);
    expect(plain.xrel).toBeUndefined();
  });

  it("reports unavailable, not not_found, when xREL's list was full", () => {
    const full = Object.assign([{ dirname: "Dishonored-FLT" }], { truncated: true });
    const missing = evaluateRelease(torrent(title), ctx(full));
    const found = evaluateRelease(
      torrent(title),
      ctx(Object.assign([{ dirname: title }], { truncated: true }))
    );
    expect(missing.xrel).toBe("unavailable");
    expect(found.xrel).toBe("verified");
  });

  it("rejects a nuked release and keeps the reason", () => {
    const nuked = evaluateRelease(
      torrent(title),
      ctx([{ dirname: title, nukeReason: "bad crack" }])
    );
    expect(nuked.xrel).toBe("nuked");
    expect(nuked.xrelNukeReason).toBe("bad crack");
    expect(nuked.accepted).toBe(false);
    expect(nuked.rejections).toContainEqual({ code: "xrel_nuked", detail: "bad crack" });
  });

  it("lets a profile override or disable the xREL boost", () => {
    const entries = [{ dirname: title }];
    const off = evaluateRelease(
      torrent(title),
      ctx(entries),
      profile({ builtInOverrides: { xrel_predb_match: { enabled: false } } })
    );
    expect(off.lines.map((line) => line.ruleId)).not.toContain("xrel_predb_match");
    const heavier = evaluateRelease(
      torrent(title),
      ctx(entries),
      profile({ builtInOverrides: { xrel_predb_match: { points: 300 } } })
    );
    expect(heavier.score).toBe(off.score + 300);
  });
});

describe("classifyTitleMatch on the labeled release dataset (Questarr-mgmt #64)", () => {
  it.each(WRONG_GAME_CASES)("%s is not a clear match for %s", (release, game) => {
    expect(["exact", "contains", "ambiguous"]).not.toContain(classifyTitleMatch(release, game));
  });

  it.each(RIGHT_GAME_CASES)("%s is not a mismatch or a sequel for %s", (release, game) => {
    expect(["mismatch", "sequel"]).not.toContain(classifyTitleMatch(release, game));
  });
});

describe("tracker topic titles", () => {
  it("accepts the game and does not read the section tag as a scene group", () => {
    const result = evaluateRelease(
      torrent("[DL] Nivalis Nights [P] [RUS + ENG + 9 / ENG] (2026, Adventure) (1.1.0071) [Portable]"),
      { gameTitle: "Nivalis Nights" }
    );
    expect(result.accepted).toBe(true);
    expect(result.lines.map((line) => line.ruleId)).not.toContain("scene_release");
  });

  it("rejects a sequel numbered in brackets", () => {
    const result = evaluateRelease(
      torrent("[DL] Hades [II] [P] [ENG] (2025, Action) (1.0) [Portable]"),
      { gameTitle: "Hades" }
    );
    expect(result.titleMatch).toBe("sequel");
    expect(result.rejections).toContainEqual({ code: "title_sequel" });
  });
});

describe("platform and edition words in titles", () => {
  const zelda = "The Legend of Zelda: Ocarina of Time";
  it.each([
    "The Legend of Zelda Ocarina of Time Switch",
    "The Legend of Zelda Ocarina of Time Switch 2",
    "The Legend of Zelda, Ocarina of Time Switch 2 [NSP]",
    "The Legend of Zelda Ocarina of Time Nintendo Switch 2",
    "The Legend of Zelda Ocarina of Time N64",
    "The Legend of Zelda Ocarina of Time Nintendo 64",
    "The Legend of Zelda Ocarina of Time Nintendo64",
    "The Legend of Zelda Ocarina of Time NintendoSwitch2",
  ])("treats %s as the game itself", (name) => {
    expect(classifyTitleMatch(name, zelda)).toBe("exact");
  });

  it("keeps a remake apart from the original game", () => {
    expect(classifyTitleMatch("Final Fantasy VII Remake", "Final Fantasy VII")).not.toBe("exact");
  });

  it("still sees a real extra word next to the platform", () => {
    expect(
      classifyTitleMatch("The Legend of Zelda Ocarina of Time Master Quest Switch 2", zelda)
    ).toBe("spinoff");
  });
});

describe("remake in release titles (#1365)", () => {
  it("never makes a remake an exact match for the original game", () => {
    expect(classifyTitleMatch("Final Fantasy VII Remake", "Final Fantasy VII")).not.toBe("exact");
    expect(classifyTitleMatch("Resident Evil 4 Remake", "Resident Evil 4")).not.toBe("exact");
    expect(classifyTitleMatch("Resident.Evil.4.Remake-CODEX", "Resident Evil 4")).not.toBe("exact");
  });

  it("matches a remake exactly when the game's own names say it is one", () => {
    expect(classifyTitleMatch("Final Fantasy VII Remake-CODEX", "Final Fantasy VII Remake")).toBe(
      "exact"
    );
    expect(
      classifyTitleMatch("Dead.Space.Remake.Deluxe.Edition-GOG", "Dead Space", [
        "Dead Space Remake",
      ])
    ).toBe("exact");
  });

  it("treats Remake as a label when IGDB knows no remake of the game", () => {
    expect(
      classifyTitleMatch(
        "The Legend of Zelda Ocarina of Time Remake",
        "The Legend of Zelda: Ocarina of Time",
        [],
        false
      )
    ).toBe("exact");
    expect(classifyTitleMatch("Some.Game.Remake-CODEX", "Some Game", [], false)).toBe("exact");
  });

  it("keeps Remake a different game when IGDB lists one, or does not say", () => {
    for (const hasOwnRemake of [true, undefined]) {
      expect(
        classifyTitleMatch("Final Fantasy VII Remake", "Final Fantasy VII", [], hasOwnRemake)
      ).not.toBe("exact");
    }
  });

  it("does not read a leading Remake as a label", () => {
    expect(classifyTitleMatch("Remake Some Game", "Some Game", [], false)).not.toBe("exact");
  });
});
