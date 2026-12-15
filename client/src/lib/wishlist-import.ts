/** Header words that mark the first line of a CSV export rather than a game. */
const HEADER_WORDS = new Set(["title", "name", "game", "games", "product"]);

/** First field of one CSV line, honouring double quotes ("Hades, the game",1). */
function firstField(line: string): string {
  if (!line.startsWith('"')) return (line.split(",")[0] ?? "").trim();
  let out = "";
  for (let i = 1; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (line[i + 1] === '"') {
        out += '"';
        i += 1;
      } else break;
    } else out += ch;
  }
  return out.trim();
}

/**
 * Turns pasted text or a CSV/TXT file into game titles: one per line, blanks and duplicates removed.
 * A plain list keeps each line whole, because titles contain commas ("Hello, Neighbor"). Only text
 * that opens with a CSV header row ("Title,Price") is read as CSV: first column of each row, header
 * dropped. A line that starts with a double quote is also read as a quoted CSV field.
 */
export function parseWishlistText(text: string): string[] {
  const lines = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const first = lines[0];
  const hasHeader =
    first !== undefined && first.includes(",") && HEADER_WORDS.has(firstField(first).toLowerCase());
  const titles = lines.map((l) => (hasHeader || l.startsWith('"') ? firstField(l) : l));
  if (hasHeader) titles.shift();
  return [...new Set(titles.filter(Boolean))];
}
