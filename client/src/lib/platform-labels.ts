/** Short labels for the IGDB platform names that are too long for a card badge. */
const SHORT_PLATFORM_NAMES: Record<string, string> = {
  "PC (Microsoft Windows)": "PC",
  Mac: "Mac",
  Linux: "Linux",
  "PlayStation 5": "PS5",
  "PlayStation 4": "PS4",
  "PlayStation 3": "PS3",
  "PlayStation 2": "PS2",
  PlayStation: "PS1",
  "PlayStation Vita": "Vita",
  "PlayStation Portable": "PSP",
  "Xbox Series X|S": "Xbox Series",
  "Xbox One": "Xbox One",
  "Xbox 360": "X360",
  "Nintendo Switch": "Switch",
  "Nintendo Switch 2": "Switch 2",
  "Nintendo 3DS": "3DS",
  "Nintendo DS": "DS",
  "Wii U": "Wii U",
  "Game Boy Advance": "GBA",
  "Game Boy Color": "GBC",
  "Super Nintendo Entertainment System": "SNES",
  "Nintendo Entertainment System": "NES",
  "Nintendo 64": "N64",
  "Sega Mega Drive/Genesis": "Genesis",
  "Sega Saturn": "Saturn",
  Dreamcast: "DC",
};

/** Badge text for an IGDB platform name: a known short form, else the name without its brackets. */
export function shortPlatformName(name: string): string {
  const known = SHORT_PLATFORM_NAMES[name];
  if (known) return known;
  const trimmed = name.replace(/\s*\(.*?\)\s*/g, " ").trim();
  return trimmed || name;
}

/** The platforms to show as badges (the first `max`) and how many more there are. */
export function platformBadgeSummary(
  platforms: readonly string[] | null | undefined,
  max = 2
): { shown: string[]; extra: number } {
  const unique = [...new Set((platforms ?? []).filter(Boolean))];
  return { shown: unique.slice(0, max), extra: Math.max(0, unique.length - max) };
}
