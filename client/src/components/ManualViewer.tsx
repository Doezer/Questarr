import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";
import { apiFetch, throwIfResNotOk } from "@/lib/queryClient";
import { useIsMobile } from "@/hooks/use-mobile";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { withBasePath } from "@/lib/app-path";

/** pdf.js is large, so it is only fetched when a manual is opened. */
async function loadPdfjs() {
  const [pdfjs, worker] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs;
}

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

function PdfPage({
  pdf,
  pageNumber,
  maxWidth,
  maxHeight,
}: Readonly<{
  pdf: PDFDocumentProxy;
  pageNumber: number;
  maxWidth: number;
  maxHeight?: number | undefined;
}>) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<unknown> } | undefined;
    setFailed(false);
    void (async () => {
      let page;
      try {
        page = await pdf.getPage(pageNumber);
      } catch {
        if (!cancelled) setFailed(true);
        return;
      }
      const canvas = canvasRef.current;
      if (cancelled || !canvas) return;
      const base = page.getViewport({ scale: 1 });
      const ratio = Math.min(globalThis.devicePixelRatio || 1, 2);
      // On wide screens a page must also fit the stage vertically, or the cover overflows it.
      const fit = Math.min(maxWidth / base.width, maxHeight ? maxHeight / base.height : Infinity);
      const viewport = page.getViewport({ scale: fit * ratio });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${Math.floor(viewport.width / ratio)}px`;
      canvas.style.height = `${Math.floor(viewport.height / ratio)}px`;
      task = page.render({ canvas, viewport });
      try {
        await task.promise;
      } catch {
        // A render cancelled by cleanup is expected; any other rejection is a real failure.
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, pageNumber, maxWidth, maxHeight]);

  // The canvas stays mounted even when a page failed, so a retry (another size or page) still has
  // something to draw on.
  return (
    <>
      {failed && (
        <div
          role="alert"
          className="flex aspect-[3/4] items-center justify-center rounded-sm bg-white/10 p-4 text-center text-sm text-muted-foreground"
          style={{ width: maxWidth }}
        >
          Page {pageNumber} could not be loaded.
        </div>
      )}
      <canvas
        ref={canvasRef}
        className={failed ? "hidden" : "rounded-sm bg-white shadow-lg"}
        role="img"
        aria-label={`Page ${pageNumber}`}
      />
    </>
  );
}

interface ManualViewerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly url: string;
  /** Called when the dialog has closed, so the caller can put focus back where it came from. */
  readonly onCloseAutoFocus?: (event: Event) => void;
}

/** Reads a PDF manual like a booklet: page by page, or as spreads on wide screens. */
export default function ManualViewer({
  open,
  onOpenChange,
  title,
  url,
  onCloseAutoFocus,
}: ManualViewerProps) {
  const isMobile = useIsMobile();
  const twoUp = isMobile === false;
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState(false);
  const [position, setPosition] = useState(1);
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageWidth, setStageWidth] = useState(600);
  const [viewportHeight, setViewportHeight] = useState(() => globalThis.innerHeight);

  useEffect(() => {
    const onResize = () => setViewportHeight(globalThis.innerHeight);
    globalThis.addEventListener("resize", onResize);
    return () => globalThis.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let task: PDFDocumentLoadingTask | null = null;
    const controller = new AbortController();
    setPdf(null);
    setError(false);
    setPosition(1);
    void (async () => {
      try {
        const res = await apiFetch(url, { signal: controller.signal });
        await throwIfResNotOk(res);
        const data = new Uint8Array(await res.arrayBuffer());
        const pdfjs = await loadPdfjs();
        if (cancelled) return;
        // The decoder modules for JPEG 2000 / JBIG2 images are served next to the app.
        const wasmUrl = new URL(withBasePath("/pdfjs-wasm/"), globalThis.location.href).href;
        // Predefined CMaps keep the text of manuals that use legacy CJK font encodings.
        const cMapUrl = new URL(withBasePath("/pdfjs-cmaps/"), globalThis.location.href).href;
        task = pdfjs.getDocument({ data, wasmUrl, cMapUrl, cMapPacked: true });
        const loaded = await task.promise;
        if (cancelled) {
          void task.destroy();
          return;
        }
        setPdf(loaded);
      } catch {
        if (!cancelled) setError(true);
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
      void task?.destroy();
    };
  }, [open, url]);

  useEffect(() => {
    const node = stageRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setStageWidth(Math.max(200, entry.contentRect.width));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [open, pdf]);

  const pageCount = pdf?.numPages ?? 0;
  const shown = visiblePages(position, pageCount, twoUp);
  const atStart = (shown[0] ?? 1) <= 1;
  const atEnd = (shown[shown.length - 1] ?? 1) >= pageCount;

  const go = useCallback(
    (direction: 1 | -1) => setPosition((p) => stepPosition(p, pageCount, twoUp, direction)),
    [pageCount, twoUp]
  );

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowRight") go(1);
    else if (event.key === "ArrowLeft") go(-1);
  };

  // The dialog is at most 95dvh tall; leave room for its title, padding and the page controls.
  const pageMaxHeight = Math.max(320, Math.floor(viewportHeight * 0.95 - 150));
  const pageWidth = Math.floor((shown.length > 1 ? stageWidth / 2 : stageWidth) - 8);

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
            <p role="alert" className="self-center text-sm">
              Could not open this manual.
            </p>
          )}
          {!error && !pdf && (
            <output className="flex items-center gap-2 self-center text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Opening manual…
            </output>
          )}
          {pdf &&
            shown.map((n) => (
              <PdfPage
                key={n}
                pdf={pdf}
                pageNumber={n}
                maxWidth={pageWidth}
                maxHeight={twoUp ? pageMaxHeight : undefined}
              />
            ))}
        </div>
        {pdf && (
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
