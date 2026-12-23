/**
 * Compares a game's parsed Steam requirements with a hardware profile. Pure, so the game
 * cards and the details page reach the same verdict without extra requests.
 *
 * Requirement text is vague, so anything that cannot be matched is `unknown`, and an overall
 * verdict never claims a game runs while part of the CPU, GPU or memory check is unknown.
 */
import { extractCpuModels, extractGpuModels } from "./hardware-models.js";
import type { RequirementSet, SystemRequirements } from "./system-requirements.js";

export interface HardwareDatabase {
  gpu: Record<string, number>;
  cpu: Record<string, number>;
}

export interface CheckedHardware {
  presetKey?: string | null | undefined;
  cpuName?: string | null | undefined;
  gpuName?: string | null | undefined;
  ramMb?: number | null | undefined;
  vramMb?: number | null | undefined;
  diskFreeMb?: number | null | undefined;
}

export type ComponentKey = "cpu" | "gpu" | "ram" | "vram" | "disk";
export type ComponentLevel = "recommended" | "minimum" | "below" | "unknown";

export interface ComponentResult {
  component: ComponentKey;
  level: ComponentLevel;
}

export type HardwareVerdict =
  | "meets_recommended"
  | "meets_minimum"
  | "below_minimum"
  | "insufficient_disk"
  | "unknown"
  | "deck_verified"
  | "deck_playable"
  | "deck_unsupported";

export interface HardwareCheck {
  verdict: HardwareVerdict;
  components: ComponentResult[];
}

/** Benchmark scores are only a proxy, so hardware within 10% of a requirement meets it. */
const TOLERANCE = 0.9;

/** Memory reported by a PC is a little under its nominal size (firmware and integrated GPUs). */
const MEMORY_TOLERANCE = 0.95;

/** The alternatives in "GTX 1060 / RX 580" are equivalents, so the easiest one is enough. */
function requiredScore(
  text: string | null | undefined,
  extract: (text: string) => string[],
  table: Record<string, number>
): number | null {
  const found = extract(text ?? "").flatMap((model) => table[model] ?? []);
  return found.length ? Math.min(...found) : null;
}

// Device families the extractors can't read, so an alternative from one of them is never ruled out.
const UNREAD_FAMILY_RE =
  /\b(?:iris|uhd|hd\s+graphics|phenom|athlon|pentium|celeron|xeon|threadripper|quadro|firepro|core\s*2)\b|\bvega\b(?![\s-]?(?:56|64)\b)/i;

// "Intel HD Graphics not supported" rules a family out, so it is no alternative.
const EXCLUSION_RE =
  /(?:(?!\bor\b)[^,;.()/|])*\b(?:not\s+(?:\w+\s+)?(?:supported|compatible)|unsupported)\b/gi;

// A vendor's name with a model number, not a memory size, clock speed or API version.
const VENDOR_RE = /\b(?:amd|ati|intel|nvidia|radeon|geforce|arc)\b/i;
const MODEL_NUMBER_RE =
  /\b(?!(?:x64|x86|dx\d)\b)(?!\d+\s*(?:[gmt]b|[gm]hz|-?bit)\b)(?:[a-z]{1,3}-?\d{2,}|\d{3,})[a-z]*\b(?!\s*(?:[gmt]b|[gm]hz)\b)/i;

/** Whether a text names a model the table lacks, which therefore can't be ruled out. */
function namesUnlisted(
  text: string | null | undefined,
  extract: (text: string) => string[],
  table: Record<string, number>
): boolean {
  const offered = (text ?? "").replace(/\((?:r|tm)\)|[®™]/gi, "").replace(EXCLUSION_RE, "");
  return (
    UNREAD_FAMILY_RE.test(offered) ||
    // An alternative such as "AMD A10-7850K" that no extractor reads.
    offered
      .split(/\bor\b|[/|]/i)
      .some(
        (part) => VENDOR_RE.test(part) && MODEL_NUMBER_RE.test(part) && !extract(part).length
      ) ||
    extract(text ?? "").some((model) => !(model in table))
  );
}

function deviceScore(
  name: string | null | undefined,
  extract: (text: string) => string[],
  table: Record<string, number>
): number | null {
  const [model] = extract(name ?? "");
  return model ? (table[model] ?? null) : null;
}

interface Comparison {
  /** Whether a requirement set asks for this component at all. */
  asks: (set: RequirementSet) => boolean;
  /** The amount or score it asks for, null when the text names nothing comparable. */
  needs: (set: RequirementSet) => number | null;
  /** Whether the set also names an alternative that can't be compared. */
  unlisted?: (set: RequirementSet) => boolean;
  has: number | null;
  tolerance: number;
}

function compare(
  { asks, needs, unlisted, has, tolerance }: Comparison,
  requirements: SystemRequirements
): ComponentLevel | null {
  const { minimum, recommended } = requirements;
  const asksMinimum = minimum !== null && asks(minimum);
  const asksRecommended = recommended !== null && asks(recommended);
  if (!asksMinimum && !asksRecommended) return null;
  if (has === null) return "unknown";

  const meets = (needed: number | null) => needed !== null && has >= needed * tolerance;
  const recommendedNeed = asksRecommended ? needs(recommended) : null;
  if (meets(recommendedNeed)) return "recommended";

  if (!asksMinimum) return "unknown";
  const minimumNeed = needs(minimum);
  if (minimumNeed === null) return "unknown";
  if (meets(minimumNeed)) return "minimum";
  return unlisted?.(minimum) ? "unknown" : "below";
}

function checkComponents(
  requirements: SystemRequirements,
  hardware: CheckedHardware,
  database: HardwareDatabase
): ComponentResult[] {
  const comparisons: [ComponentKey, Comparison][] = [
    [
      "cpu",
      {
        asks: (set) => set.cpu !== null,
        needs: (set) => requiredScore(set.cpu, extractCpuModels, database.cpu),
        unlisted: (set) => namesUnlisted(set.cpu, extractCpuModels, database.cpu),
        has: deviceScore(hardware.cpuName, extractCpuModels, database.cpu),
        tolerance: TOLERANCE,
      },
    ],
    [
      "gpu",
      {
        asks: (set) => set.gpu !== null,
        needs: (set) => requiredScore(set.gpu, extractGpuModels, database.gpu),
        unlisted: (set) => namesUnlisted(set.gpu, extractGpuModels, database.gpu),
        has: deviceScore(hardware.gpuName, extractGpuModels, database.gpu),
        tolerance: TOLERANCE,
      },
    ],
    [
      "ram",
      {
        asks: (set) => set.ramMb !== null,
        needs: (set) => set.ramMb,
        has: hardware.ramMb ?? null,
        tolerance: MEMORY_TOLERANCE,
      },
    ],
    // Video memory and free space are optional in a profile: left empty, they are not checked.
    [
      "vram",
      {
        asks: (set) => hardware.vramMb != null && set.vramMb !== null,
        needs: (set) => set.vramMb,
        has: hardware.vramMb ?? null,
        tolerance: MEMORY_TOLERANCE,
      },
    ],
    [
      "disk",
      {
        asks: (set) => hardware.diskFreeMb != null && set.diskMb !== null,
        needs: (set) => set.diskMb,
        has: hardware.diskFreeMb ?? null,
        tolerance: 1,
      },
    ],
  ];

  return comparisons.flatMap(([component, comparison]) => {
    const level = compare(comparison, requirements);
    return level ? [{ component, level }] : [];
  });
}

function overallVerdict(components: ComponentResult[]): HardwareVerdict {
  const below = components.filter((c) => c.level === "below");
  if (below.some((c) => c.component !== "disk")) return "below_minimum";
  if (below.length) return "insufficient_disk";

  // Without at least one of these, matching memory or disk alone says nothing about the game.
  const core = components.filter((c) => ["cpu", "gpu", "ram"].includes(c.component));
  if (!core.length || components.some((c) => c.level === "unknown")) return "unknown";
  return components.every((c) => c.level === "recommended") ? "meets_recommended" : "meets_minimum";
}

const DECK_VERDICTS: Record<string, HardwareVerdict> = {
  verified: "deck_verified",
  playable: "deck_playable",
  unsupported: "deck_unsupported",
};

export function currentRequirements(game: {
  steamAppId?: number | null;
  systemRequirements?: SystemRequirements | null;
}): SystemRequirements | null {
  const requirements = game.systemRequirements;
  if (!requirements || (!requirements.minimum && !requirements.recommended)) return null;
  return game.steamAppId == null || game.steamAppId === requirements.steamAppId
    ? requirements
    : null;
}

/** Null when there is nothing to compare with: no requirements and no Steam Deck rating. */
export function checkHardware(
  game: {
    steamAppId?: number | null;
    systemRequirements?: SystemRequirements | null;
    deckStatus?: string | null;
  },
  hardware: CheckedHardware,
  database: HardwareDatabase
): HardwareCheck | null {
  // Requirements fetched for another Steam app are left over from before the game was relinked.
  const requirements = currentRequirements(game);
  const components = requirements ? checkComponents(requirements, hardware, database) : [];

  // Valve has tested the game on the device itself, which beats any estimate from specs.
  const isDeck = hardware.presetKey?.startsWith("steam-deck") ?? false;
  const deck = isDeck ? DECK_VERDICTS[game.deckStatus ?? ""] : undefined;
  if (!deck && !components.length) return null;
  if (isDeck) {
    // Free space is exact, while a rating says nothing about it and desktop figures say nothing
    // reliable about the Deck.
    const full = components.some((c) => c.component === "disk" && c.level === "below");
    return { verdict: full ? "insufficient_disk" : (deck ?? "unknown"), components };
  }
  return { verdict: overallVerdict(components), components };
}
