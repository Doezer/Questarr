// "v7 1" / "v7_1_2": some indexers write spaces or underscores where the release has dots. Only
// short digit groups directly after a "v<number>" token are joined, so a build id or a size
// that follows ("v8 0 772884", "v1 5 GB") is left alone. The joined digits must end the name, meet
// a "-" (the release group) or a bracket, with an optional space before it, or precede a long build id: a word after them
// ("2 DLCs", "64-bit", "5 GiB Repack") means they are not part of the version.
const SPACED_VERSION = new RegExp(
  String.raw`(?<![a-z0-9])(v\s?\d+(?:\.\d+)*)((?:[ _]\d{1,3}(?![a-z0-9]|[.,]\d)(?![ _]\d{3}[ _]?-?[ _]?[kmgt]i?b(?![a-z]))(?![ _]?-?[ _]?(?:bit|[kmgt]i?b)(?![a-z])))+)(?=$|[ _]?[\-()\[\]]|[ _]\d{4,}|[ _]to[ _]v?\s?\d|[ _]\d{1,4}(?:[.,]\d+)?[ _]?-?[ _]?[kmgt]i?b(?![a-z]))`,
  "gi"
);

export function joinSpacedVersions(name: string): string {
  return name.replace(
    SPACED_VERSION,
    (_whole, head: string, tail: string) => `${head}${tail.replace(/[ _]/g, ".")}`
  );
}
