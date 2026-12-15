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

function cleanLines(text: string): string[] {
  return (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

/**
 * Pasted text: one title per line, blanks and duplicates removed. Each line is kept whole, because
 * titles contain commas ("Hello, Neighbor") and nothing in plain text says which format it is.
 */
export function parseWishlistText(text: string): string[] {
  return [...new Set(cleanLines(text))];
}

/**
 * A CSV file the user picked: the first column of each row, with a leading header row (Title, Name,
 * Game...) dropped. Only used for files named .csv, where the format is not a guess.
 */
export function parseWishlistCsv(text: string): string[] {
  const titles = cleanLines(text).map(firstField);
  if (titles[0] && HEADER_WORDS.has(titles[0].toLowerCase())) titles.shift();
  return [...new Set(titles.filter(Boolean))];
}
