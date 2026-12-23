/**
 * Turns a device name or a requirement line into comparable model keys, for example
 * "NVIDIA GeForce GTX 1060 6GB" and "GTX 1060 or equivalent" both give `gtx 1060`.
 * The benchmark table is built with the same functions, so both sides always agree.
 */

// A laptop marker may be glued to the model ("RTX3060Laptop"), so it ends a model like a space does.
// "LaptopGPU" written as one word is the same marker.
const MARKER = String.raw`(?:laptop|mobile|max-q)(?=gpu\b|\b)`;
const END = String.raw`(?=${MARKER}|\b)`;
// Any other glued letters stay in the key, so that an unlisted variant is not read as its base card.
const TAIL = `((?:(?!${MARKER})[a-z0-9])*)`;

const NVIDIA_RE = new RegExp(
  String.raw`\b(rtx|gtx|gts|gt)[\s-]?(\d{3,4})(m\b)?(?:[\s-]?(ti)(?=super|${MARKER}|\b))?` +
    String.raw`(?:[\s-]?(super)${END})?${TAIL}`,
  "g"
);
const RADEON_RE = new RegExp(
  String.raw`\b(rx|r9|r7|r5|hd)[\s-]?(\d{3,4})(?:[\s-]?(xtx|xt|gre|m|x)${END})?${TAIL}`,
  "g"
);
const VEGA_RE = /\brx[\s-]?vega[\s-]?(56|64)\b/g;
const ARC_RE = /\barc[\s-]?([ab]\d{3}m?)\b/g;

const INTEL_CORE_RE = /\bi([3579])[\s-]?(\d{3,5})([a-z0-9]*)\b/g;
const INTEL_ULTRA_RE = /\bultra[\s-]?([579])[\s-]?(\d{3}[a-z]{0,2})\b/g;
const RYZEN_RE = /\bryzen[\s-]?([3579])[\s-]?(?:pro[\s-])?(\d{4}[a-z0-9]*)\b/g;
const FX_RE = /\bfx[\s-]?(\d{4}[a-z]*)\b/g;

// A laptop marker counts only when it directly follows the model, so that "GTX 970 or mobile
// equivalent" and the other cards of a mixed line stay desktop models.
const LAPTOP_RE = new RegExp(String.raw`^(?:with\s+)?${MARKER}`);
// What may sit between a model and its laptop marker: "Ada Generation", a memory size, brackets.
const BEFORE_LAPTOP_RE = [/^ada(?:\s+generation)?\s+/, /^\d+\s?gb\s*,?/];
const SEPARATORS_RE = /^[\s()-]+/;

function laptopSuffix(value: string, match: RegExpMatchArray): string {
  let rest = value.slice((match.index ?? 0) + match[0].length).replace(SEPARATORS_RE, "");
  for (const filler of BEFORE_LAPTOP_RE) {
    rest = rest.replace(filler, "").replace(SEPARATORS_RE, "");
  }
  return LAPTOP_RE.test(rest) ? " laptop" : "";
}

function clean(text: string): string {
  return text.toLowerCase().replace(/[®™]|\((?:r|tm)\)/g, "");
}

function unique(keys: string[]): string[] {
  return [...new Set(keys)];
}

/** Graphics card models named in a text, in the order of the families above. */
export function extractGpuModels(text: string): string[] {
  const value = clean(text);
  const keys: string[] = [];
  for (const match of value.matchAll(NVIDIA_RE)) {
    const [, family, number, mobile, ti, superSuffix, tail] = match;
    keys.push(
      [`${family} ${number}${mobile ?? ""}`, ti, superSuffix].filter(Boolean).join(" ") +
        tail +
        laptopSuffix(value, match)
    );
  }
  for (const match of value.matchAll(RADEON_RE)) {
    const [, family, number, suffix, tail] = match;
    keys.push(
      [`${family} ${number}`, suffix].filter(Boolean).join(" ") + tail + laptopSuffix(value, match)
    );
  }
  for (const [, number] of value.matchAll(VEGA_RE)) keys.push(`rx vega ${number}`);
  for (const [, model] of value.matchAll(ARC_RE)) keys.push(`arc ${model}`);
  return unique(keys);
}

/** Processor models named in a text. A bare "Core i5" names no model and gives nothing. */
export function extractCpuModels(text: string): string[] {
  const value = clean(text);
  const keys: string[] = [];
  for (const [, tier, number, suffix] of value.matchAll(INTEL_CORE_RE)) {
    keys.push(`i${tier}-${number}${suffix}`);
  }
  for (const [, tier, number] of value.matchAll(INTEL_ULTRA_RE)) {
    keys.push(`ultra ${tier} ${number}`);
  }
  for (const [, tier, number] of value.matchAll(RYZEN_RE)) keys.push(`ryzen ${tier} ${number}`);
  for (const [, number] of value.matchAll(FX_RE)) keys.push(`fx-${number}`);
  return unique(keys);
}
