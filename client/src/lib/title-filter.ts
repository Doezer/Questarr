/** Splits a comma-separated "title contains" filter into lowercase terms. */
export function parseTitleTerms(input: string): string[] {
  return input
    .split(",")
    .map((term) => term.trim().toLowerCase())
    .filter((term) => term.length > 0);
}

/** True when there are no terms, or the title contains at least one of them (case-insensitive). */
export function matchesTitleTerms(title: string, terms: string[]): boolean {
  if (terms.length === 0) return true;
  const lower = title.toLowerCase();
  return terms.some((term) => lower.includes(term));
}
