import { useEffect, useRef, useState } from "react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";
import { apiFetch, throwIfResNotOk } from "@/lib/queryClient";
import { BookViewer } from "@/components/BookViewer";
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

export { visiblePages, stepPosition } from "@/components/BookViewer";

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
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let task: PDFDocumentLoadingTask | null = null;
    const controller = new AbortController();
    setPdf(null);
    setError(false);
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
  }, [open, url, attempt]);

  return (
    <BookViewer
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      pageCount={pdf?.numPages ?? 0}
      loading={!pdf}
      error={error}
      loadingText="Opening manual…"
      errorText="Could not open this manual."
      onRetry={() => setAttempt((n) => n + 1)}
      resetKey={url}
      onCloseAutoFocus={onCloseAutoFocus}
      renderPage={(n, box) =>
        pdf && <PdfPage pdf={pdf} pageNumber={n} maxWidth={box.width} maxHeight={box.maxHeight} />
      }
    />
  );
}
