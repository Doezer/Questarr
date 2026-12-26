/** Tailwind's min-width breakpoints, in px, in the order they apply. */
const BREAKPOINTS = [
  ["sm", 640],
  ["md", 768],
  ["lg", 1024],
  ["xl", 1280],
] as const;

/** Tailwind classes that lay out `columns` cards per row, narrowing on smaller screens. */
export function gridColumnClasses(columns: number): string {
  switch (columns) {
    case 2:
      return "grid-cols-2";
    case 3:
      return "grid-cols-2 sm:grid-cols-3";
    case 4:
      return "grid-cols-2 sm:grid-cols-3 md:grid-cols-4";
    case 5:
      return "grid-cols-2 sm:grid-cols-3 md:grid-cols-5";
    case 6:
      return "grid-cols-2 sm:grid-cols-3 md:grid-cols-6";
    case 7:
      return "grid-cols-2 sm:grid-cols-4 md:grid-cols-7";
    case 8:
      return "grid-cols-2 sm:grid-cols-4 md:grid-cols-8";
    case 9:
      return "grid-cols-2 sm:grid-cols-4 md:grid-cols-9";
    case 10:
      return "grid-cols-2 sm:grid-cols-4 md:grid-cols-10";
    default:
      return "grid-cols-2 sm:grid-cols-3 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-10";
  }
}

/**
 * How many columns the classes from {@link gridColumnClasses} produce at a viewport width. Used to
 * split a long list into rows of the same size the CSS grid would wrap at.
 */
export function columnsAtWidth(classes: string, viewportWidth: number): number {
  let columns = 1;
  for (const token of classes.split(/\s+/)) {
    const match = /^(?:(sm|md|lg|xl):)?grid-cols-(\d+)$/.exec(token);
    if (!match) continue;
    const breakpoint = BREAKPOINTS.find(([name]) => name === match[1]);
    if (breakpoint && viewportWidth < breakpoint[1]) continue;
    columns = Number(match[2]);
  }
  return columns;
}
