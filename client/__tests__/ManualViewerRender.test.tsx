/** @vitest-environment jsdom */
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const destroy = vi.fn();
const renderPage = vi.fn(() => ({ cancel: vi.fn(), promise: Promise.resolve() }));
const getPage = vi.fn(async () => ({
  getViewport: ({ scale }: { scale: number }) => ({ width: 100 * scale, height: 150 * scale }),
  render: renderPage,
}));

const getDocument = vi.fn((_options: { data: Uint8Array; wasmUrl?: string; cMapUrl?: string }) => ({
  promise: Promise.resolve({ numPages: 5, getPage }),
  destroy,
}));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: (options: { data: Uint8Array; wasmUrl?: string; cMapUrl?: string }) =>
    getDocument(options),
}));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({ default: "worker.js" }));

let mobile = false;
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => mobile }));

let fetchOk = true;
vi.mock("@/lib/queryClient", () => ({
  apiFetch: vi.fn(async () => ({
    ok: fetchOk,
    status: fetchOk ? 200 : 500,
    statusText: "",
    text: async () => "",
    arrayBuffer: async () => new ArrayBuffer(8),
  })),
  throwIfResNotOk: vi.fn(async (res: { ok: boolean }) => {
    if (!res.ok) throw new Error("bad");
  }),
}));

import ManualViewer from "../src/components/ManualViewer";

beforeEach(() => {
  mobile = false;
  fetchOk = true;
  destroy.mockClear();
  renderPage.mockClear();
  getPage.mockClear();
});

describe("ManualViewer", () => {
  it("tells pdf.js where to load the image decoders from", async () => {
    render(<ManualViewer open onOpenChange={() => {}} title="Guide" url="/m/file" />);
    await screen.findByText("Page 1 of 5");
    const options = getDocument.mock.calls[0]?.[0];
    expect(options?.wasmUrl).toMatch(/\/pdfjs-wasm\/$/);
    expect(options?.cMapUrl).toMatch(/\/pdfjs-cmaps\/$/);
  });

  it("shows a page-level message when a page cannot be retrieved", async () => {
    getPage.mockRejectedValueOnce(new Error("bad page"));
    render(<ManualViewer open onOpenChange={() => {}} title="Guide" url="/m/file" />);
    expect(await screen.findByText("Page 1 could not be loaded.")).toBeInTheDocument();
  });

  it("shows a page-level message when rendering a page fails", async () => {
    renderPage.mockImplementationOnce(() => ({
      cancel: vi.fn(),
      promise: Promise.reject(new Error("render failed")),
    }));
    render(<ManualViewer open onOpenChange={() => {}} title="Guide" url="/m/file" />);
    expect(await screen.findByText("Page 1 could not be loaded.")).toBeInTheDocument();
  });

  it("opens on the cover and turns pages with the buttons", async () => {
    render(<ManualViewer open onOpenChange={() => {}} title="Guide" url="/m/file" />);
    expect(await screen.findByText("Page 1 of 5")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(await screen.findByText("Pages 2–3 of 5")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(await screen.findByText("Pages 4–5 of 5")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
    expect(await screen.findByText("Pages 2–3 of 5")).toBeInTheDocument();
  });

  it("turns pages with the arrow keys", async () => {
    render(<ManualViewer open onOpenChange={() => {}} title="Guide" url="/m/file" />);
    await screen.findByText("Page 1 of 5");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowRight" });
    expect(await screen.findByText("Pages 2–3 of 5")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowLeft" });
    expect(await screen.findByText("Page 1 of 5")).toBeInTheDocument();
  });

  it("shows one page at a time on a phone", async () => {
    mobile = true;
    render(<ManualViewer open onOpenChange={() => {}} title="Guide" url="/m/file" />);
    await screen.findByText("Page 1 of 5");
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(await screen.findByText("Page 2 of 5")).toBeInTheDocument();
  });

  it("says so when the file cannot be opened", async () => {
    fetchOk = false;
    render(<ManualViewer open onOpenChange={() => {}} title="Guide" url="/m/file" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not open this manual.");
  });

  it("releases the document when closed", async () => {
    const { unmount } = render(
      <ManualViewer open onOpenChange={() => {}} title="Guide" url="/m/file" />
    );
    await screen.findByText("Page 1 of 5");
    unmount();
    expect(destroy).toHaveBeenCalled();
  });
});
