import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { useIsMobile } from "@/hooks/use-mobile";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

/**
 * The pages shown for a given position. On wide screens the book opens like a real one: the cover
 * on its own, then spreads of two pages (2-3, 4-5, ...). On narrow screens it is one page at a time.
 */
export function visiblePages(position: number, pageCount: number, twoUp: boolean): number[] {
  if (pageCount <= 0) return [];
  const page = Math.min(Math.max(position, 1), pageCount);
  if (!twoUp || page === 1) return [page];
  const left = page % 2 === 0 ? page : page - 1;
  return left + 1 <= pageCount ? [left, left + 1] : [left];
}

/** The position to go to from the current one; clamped at both ends. */
export function stepPosition(
  position: number,
  pageCount: number,
  twoUp: boolean,
  direction: 1 | -1
): number {
  const shown = visiblePages(position, pageCount, twoUp);
  const first = shown[0] ?? 1;
  const last = shown[shown.length - 1] ?? 1;
  const next = direction === 1 ? last + 1 : first - (twoUp && first > 2 ? 2 : 1);
  return Math.min(Math.max(next, 1), Math.max(pageCount, 1));
}

export interface BookPageBox {
  /** Width the page may use, in CSS pixels. */
  readonly width: number;
  /** Height the page may use on wide screens; undefined on phones, where the stage scrolls. */
  readonly maxHeight: number | undefined;
}

interface BookViewerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  /** 0 while the content is still loading. */
  readonly pageCount: number;
  readonly loading: boolean;
  readonly error: boolean;
  readonly loadingText: string;
  readonly errorText: string;
  /** When given, the error state offers a Retry button that calls it. */
  readonly onRetry?: (() => void) | undefined;
  /** Changing this goes back to the first page (a different document was opened). */
  readonly resetKey: string;
  readonly renderPage: (pageNumber: number, box: BookPageBox) => ReactNode;
  /** Called when the dialog has closed, so the caller can put focus back where it came from. */
  readonly onCloseAutoFocus?: ((event: Event) => void) | undefined;
}

/**
 * A page-turning book in a dialog: one page at a time on phones, spreads on wide screens, with
 * previous/next buttons and arrow keys. What a page shows is up to the caller.
 */
export function BookViewer({
  open,
  onOpenChange,
  title,
  pageCount,
  loading,
  error,
  loadingText,
  errorText,
  onRetry,
  resetKey,
  renderPage,
  onCloseAutoFocus,
}: BookViewerProps) {
  const isMobile = useIsMobile();
  const twoUp = isMobile === false;
  const [position, setPosition] = useState(1);
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageWidth, setStageWidth] = useState(600);
  const [viewportHeight, setViewportHeight] = useState(() => globalThis.innerHeight);
  const ready = pageCount > 0;

  useEffect(() => {
    const onResize = () => setViewportHeight(globalThis.innerHeight);
    globalThis.addEventListener("resize", onResize);
    return () => globalThis.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (open) setPosition(1);
  }, [open, resetKey]);

  useEffect(() => {
    const node = stageRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setStageWidth(Math.max(200, entry.contentRect.width));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [open, ready]);

  const shown = visiblePages(position, pageCount, twoUp);
  const atStart = (shown[0] ?? 1) <= 1;
  const atEnd = (shown[shown.length - 1] ?? 1) >= pageCount;

  const go = useCallback(
    (direction: 1 | -1) => setPosition((p) => stepPosition(p, pageCount, twoUp, direction)),
    [pageCount, twoUp]
  );

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.target instanceof HTMLTextAreaElement) return;
    if (event.key === "ArrowRight") go(1);
    else if (event.key === "ArrowLeft") go(-1);
  };

  // The dialog is at most 95dvh tall; leave room for its title, padding and the page controls.
  const pageMaxHeight = Math.max(320, Math.floor(viewportHeight * 0.95 - 150));
  const box: BookPageBox = {
    width: Math.floor((shown.length > 1 ? stageWidth / 2 : stageWidth) - 8),
    maxHeight: twoUp ? pageMaxHeight : undefined,
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[95dvh] max-w-5xl flex-col gap-3 p-3 sm:p-4"
        aria-describedby={undefined}
        onKeyDown={onKeyDown}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogTitle className="truncate pr-8 text-base">{title}</DialogTitle>
        <div
          ref={stageRef}
          className="flex min-h-[40dvh] flex-1 items-start justify-center gap-1 overflow-auto rounded-md bg-muted/40 p-2"
        >
          {error && (
            <div className="flex flex-col items-center gap-3 self-center text-center">
              <p role="alert" className="text-sm">
                {errorText}
              </p>
              {onRetry && (
                <Button variant="outline" className="min-h-11 min-w-11" onClick={onRetry}>
                  Retry
                </Button>
              )}
            </div>
          )}
          {!error && loading && (
            <output className="flex items-center gap-2 self-center text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> {loadingText}
            </output>
          )}
          {ready && shown.map((n) => <div key={n}>{renderPage(n, box)}</div>)}
        </div>
        {ready && (
          <div className="flex items-center justify-between gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => go(-1)}
              disabled={atStart}
              aria-label="Previous page"
              className="min-h-11 min-w-11"
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <output className={cn("text-sm text-muted-foreground")} aria-live="polite">
              {shown.length > 1 ? `Pages ${shown[0]}–${shown[1]}` : `Page ${shown[0]}`} of{" "}
              {pageCount}
            </output>
            <Button
              variant="outline"
              size="sm"
              onClick={() => go(1)}
              disabled={atEnd}
              aria-label="Next page"
              className="min-h-11 min-w-11"
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
