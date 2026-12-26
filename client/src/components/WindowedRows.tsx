import { Fragment, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { defaultRangeExtractor, useVirtualizer, type Range } from "@tanstack/react-virtual";

/** The nearest ancestor that scrolls, so rows are measured against it and not the page. */
export function findScrollParent(node: HTMLElement): HTMLElement | null {
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent);
    if (overflowY === "auto" || overflowY === "scroll") return parent;
  }
  return null;
}

interface WindowedRowsProps {
  /** Number of rows in the whole list. */
  readonly count: number;
  /** Height guess for a row that has not been drawn yet, in px. */
  readonly estimateRowHeight: number;
  /** Renders row `index`. The result must be a single element. */
  readonly renderRow: (index: number) => ReactNode;
  /** Rows kept mounted beyond the visible ones, on each side. */
  readonly overscan?: number;
  /** Class for every row wrapper; use it for the gap below a row. */
  readonly rowClassName?: string;
  /** Style for every row wrapper. */
  readonly rowStyle?: React.CSSProperties;
  /** Class for the element that holds the rows (it must be the rows' direct parent). */
  readonly className?: string;
  /** Style for the holder, for example the template columns of a list. */
  readonly style?: React.CSSProperties;
  readonly "data-testid"?: string;
  readonly "aria-busy"?: boolean;
  /** Rendered before the rows, for a list header that has to stay in the same grid. */
  readonly header?: ReactNode;
}

/**
 * Draws only the rows near the screen, and stands in for the rest with two spacers, so a library of
 * thousands of games mounts a few dozen cards instead of every one. Rows stay in normal flow (no
 * absolute positioning), so CSS grid and subgrid layouts keep working inside them.
 */
export default function WindowedRows({
  count,
  estimateRowHeight,
  renderRow,
  overscan = 6,
  rowClassName,
  rowStyle,
  className,
  style,
  header,
  "data-testid": testId,
  "aria-busy": ariaBusy,
}: WindowedRowsProps) {
  const holderRef = useRef<HTMLDivElement>(null);
  const topSpacerRef = useRef<HTMLDivElement>(null);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);

  useLayoutEffect(() => {
    if (holderRef.current) setScrollElement(findScrollParent(holderRef.current));
  }, []);

  // Where the rows start inside the scrolling container. It moves when content above changes
  // (filters panel, header), so it is re-read after every render and only stored when it differs.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally runs after every render
  useLayoutEffect(() => {
    const spacer = topSpacerRef.current;
    if (!spacer || !scrollElement) return;
    const margin = Math.round(
      spacer.getBoundingClientRect().top -
        scrollElement.getBoundingClientRect().top +
        scrollElement.scrollTop
    );
    setScrollMargin((previous) => (previous === margin ? previous : margin));
  });

  // The row holding keyboard focus stays mounted, or scrolling away would drop focus to the page.
  const rangeExtractor = useCallback((range: Range) => {
    const indexes = defaultRangeExtractor(range);
    const active = document.activeElement;
    const holder = holderRef.current;
    if (holder && active && holder.contains(active)) {
      const row = (active as HTMLElement).closest<HTMLElement>("[data-row-index]");
      const focused = row ? Number(row.dataset["rowIndex"]) : Number.NaN;
      if (Number.isInteger(focused) && focused < range.count && !indexes.includes(focused)) {
        indexes.push(focused);
        indexes.sort((a, b) => a - b);
      }
    }
    return indexes;
  }, []);

  // Rows not yet drawn are guessed from the last row that was, which beats a fixed number once
  // the real card height (cover, text, viewport width) is known.
  const lastMeasured = useRef<number | null>(null);

  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scrollElement,
    estimateSize: () => lastMeasured.current ?? estimateRowHeight,
    overscan,
    scrollMargin,
    rangeExtractor,
    // Rows can be taller than the estimate before images load; measuring keeps offsets right.
    measureElement: (element) => {
      const height = element.getBoundingClientRect().height;
      if (height > 0) lastMeasured.current = height;
      return height;
    },
  });

  const items = virtualizer.getVirtualItems();
  const first = items[0];
  const last = items[items.length - 1];
  const topPad = first ? Math.max(0, first.start - scrollMargin) : 0;
  const bottomPad = last ? Math.max(0, virtualizer.getTotalSize() - (last.end - scrollMargin)) : 0;

  return (
    <div
      ref={holderRef}
      className={className}
      style={style}
      data-testid={testId}
      aria-busy={ariaBusy}
    >
      {header}
      <div ref={topSpacerRef} aria-hidden="true" style={{ gridColumn: "1 / -1", height: topPad }} />
      {items.map((item, position) => {
        // A row kept mounted for keyboard focus can sit far from the visible window: a spacer
        // stands in for the rows between, so the visible ones keep their offsets.
        const previous = items[position - 1];
        const gap = previous ? Math.max(0, item.start - previous.end) : 0;
        return (
          <Fragment key={item.key}>
            {gap > 0 && <div aria-hidden="true" style={{ gridColumn: "1 / -1", height: gap }} />}
            <div
              data-index={item.index}
              data-row-index={item.index}
              ref={virtualizer.measureElement}
              className={rowClassName}
              style={rowStyle}
            >
              {renderRow(item.index)}
            </div>
          </Fragment>
        );
      })}
      <div aria-hidden="true" style={{ gridColumn: "1 / -1", height: bottomPad }} />
    </div>
  );
}
