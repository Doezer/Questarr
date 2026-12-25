/** @vitest-environment jsdom */
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

import GameManuals from "../src/components/GameManuals";
import { createTestQueryClient, getRequestUrl } from "./test-utils";

const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: toastSpy }) }));
vi.mock("../src/components/ManualViewer", () => ({
  default: ({
    title,
    onOpenChange,
    onCloseAutoFocus,
  }: {
    title: string;
    onOpenChange: (o: boolean) => void;
    onCloseAutoFocus?: (e: Event) => void;
  }) => (
    <div data-testid="viewer">
      {title}
      <button onClick={() => onOpenChange(false)}>close viewer</button>
      <button onClick={() => onCloseAutoFocus?.(new Event("focus", { cancelable: true }))}>
        finish closing
      </button>
    </div>
  ),
}));

const GAME_ID = "game-1";
const URL_MANUALS = `/api/games/${GAME_ID}/manuals`;

interface Manual {
  id: string;
  title: string;
  fileSize: number;
  createdAt: string | null;
  url: string;
}

let manuals: Manual[];
let failList: boolean;
let failUpload: boolean;
let failSearch: boolean;
let requests: { method: string; url: string }[];

function json(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    json: async () => data,
    text: async () => JSON.stringify(data),
    clone() {
      return this;
    },
  } as Response;
}

beforeEach(() => {
  toastSpy.mockClear();
  failList = false;
  failUpload = false;
  failSearch = false;
  requests = [];
  manuals = [
    {
      id: "m1",
      title: "Quest Guide",
      fileSize: 2_500_000,
      createdAt: null,
      url: `${URL_MANUALS}/m1/file`,
    },
  ];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = getRequestUrl(input);
    const method = (init?.method ?? "GET").toUpperCase();
    requests.push({ method, url });
    if (url === URL_MANUALS && method === "GET") {
      return failList ? json({ error: "x" }, 500) : json(manuals);
    }
    if (url === URL_MANUALS && method === "POST") {
      if (failUpload) return json({ error: "x" }, 400);
      manuals = [...manuals, { ...manuals[0]!, id: "m2", title: "New" }];
      return json(manuals[1], 201);
    }
    if (url === `${URL_MANUALS}/search` && method === "GET") {
      return failSearch
        ? json({ error: "x" }, 502)
        : json({
            results: [
              {
                identifier: "quest-manual",
                title: "Quest manual",
                pageUrl: "https://archive.org/details/quest-manual",
              },
            ],
          });
    }
    if (url === `${URL_MANUALS}/import` && method === "POST") {
      manuals = [...manuals, { ...manuals[0]!, id: "m3", title: "Imported" }];
      return json(manuals[1], 201);
    }
    const item = url.match(/\/manuals\/(.+)$/);
    if (item && method === "DELETE") {
      manuals = manuals.filter((m) => m.id !== item[1]);
      return json({}, 204);
    }
    if (item && method === "PATCH") {
      const { title } = JSON.parse(String(init?.body)) as { title: string };
      manuals = manuals.map((m) => (m.id === item[1] ? { ...m, title } : m));
      return json(manuals[0]);
    }
    return json({}, 404);
  }) as typeof fetch;
});

function renderManuals() {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <GameManuals gameId={GAME_ID} />
    </QueryClientProvider>
  );
}

describe("GameManuals", () => {
  it("lists manuals with their size and opens one in the viewer", async () => {
    renderManuals();
    expect(await screen.findByText("Quest Guide")).toBeInTheDocument();
    expect(screen.getByText("2.5 MB")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Quest Guide"));
    expect(await screen.findByTestId("viewer")).toHaveTextContent("Quest Guide");
    fireEvent.click(screen.getByText("close viewer"));
    await waitFor(() => expect(screen.queryByTestId("viewer")).not.toBeInTheDocument());
  });

  it("puts focus back on the manual that was opened", async () => {
    renderManuals();
    const opener = (await screen.findByText("Quest Guide")).closest("button") as HTMLElement;
    fireEvent.click(opener);
    fireEvent.click(await screen.findByText("finish closing"));
    expect(opener).toHaveFocus();
  });

  it("lists the generated booklet first and opens it", async () => {
    renderManuals();
    const row = (await screen.findByText("Game booklet")).closest("button") as HTMLElement;
    expect(screen.getByText("Generated")).toBeInTheDocument();
    fireEvent.click(row);
    // The booklet endpoint is not stubbed here, so the viewer opens on its error state.
    expect(await screen.findByText("Could not build the booklet.")).toBeInTheDocument();
  });

  it("shows an empty state", async () => {
    manuals = [];
    renderManuals();
    expect(await screen.findByText("No manuals yet.")).toBeInTheDocument();
  });

  it("shows an error with a retry when the list fails", async () => {
    failList = true;
    renderManuals();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load your manuals.");
    failList = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Quest Guide")).toBeInTheDocument();
  });

  it("uploads a chosen PDF and refreshes the list", async () => {
    renderManuals();
    await screen.findByText("Quest Guide");
    const input = screen.getByLabelText("Upload manual");
    const file = new File(["%PDF-1.4"], "x.pdf", { type: "application/pdf" });
    fireEvent.change(input, { target: { files: [file] } });
    expect(await screen.findByText("New")).toBeInTheDocument();
    expect(requests.some((r) => r.method === "POST" && r.url === URL_MANUALS)).toBe(true);
  });

  it("reports a failed upload", async () => {
    failUpload = true;
    renderManuals();
    await screen.findByText("Quest Guide");
    const file = new File(["x"], "x.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText("Upload manual"), { target: { files: [file] } });
    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({ description: "Failed to upload the manual" })
      )
    );
  });

  it("deletes a manual", async () => {
    renderManuals();
    await screen.findByText("Quest Guide");
    fireEvent.click(screen.getByRole("button", { name: "Delete Quest Guide" }));
    expect(requests.some((r) => r.method === "DELETE")).toBe(false);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.getByText("No manuals yet.")).toBeInTheDocument());
    expect(requests.some((r) => r.method === "DELETE" && r.url.endsWith("/manuals/m1"))).toBe(true);
  });

  it("renames a manual", async () => {
    renderManuals();
    await screen.findByText("Quest Guide");
    fireEvent.click(screen.getByRole("button", { name: "Rename Quest Guide" }));
    const input = await screen.findByLabelText("Manual title");
    fireEvent.change(input, { target: { value: "  Better title " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Better title")).toBeInTheDocument();
    expect(screen.queryByLabelText("Manual title")).not.toBeInTheDocument();
    expect(requests.some((r) => r.method === "PATCH" && r.url.endsWith("/manuals/m1"))).toBe(true);
  });

  it("finds a manual on the Internet Archive and adds it", async () => {
    renderManuals();
    await screen.findByText("Quest Guide");
    fireEvent.click(screen.getByRole("button", { name: /Find manual/ }));
    expect(await screen.findByText("Quest manual")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Quest manual on archive.org" })).toHaveAttribute(
      "href",
      "https://archive.org/details/quest-manual"
    );
    fireEvent.click(screen.getByRole("button", { name: "Add Quest manual" }));
    expect(await screen.findByText("Imported")).toBeInTheDocument();
    expect(requests.some((r) => r.method === "POST" && r.url === `${URL_MANUALS}/import`)).toBe(
      true
    );
  });

  it("shows an error when the Internet Archive search fails", async () => {
    failSearch = true;
    renderManuals();
    await screen.findByText("Quest Guide");
    fireEvent.click(screen.getByRole("button", { name: /Find manual/ }));
    expect(await screen.findByText("Could not search the Internet Archive.")).toBeInTheDocument();
  });
});
