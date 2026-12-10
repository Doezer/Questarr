/** @vitest-environment jsdom */
import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RssFeed } from "@shared/schema";

import FeedMappingDialog from "../src/components/FeedMappingDialog";
import { createTestQueryClient, getRequestUrl } from "./test-utils";

const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: toastSpy }) }));

// Radix Select doesn't open in jsdom: a native <select> keeps the dialog's own logic under test.
vi.mock("@/components/ui/select", () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value: string;
    onValueChange: (value: string) => void;
    children: React.ReactNode;
  }) => (
    <select value={value} onChange={(e) => onValueChange(e.target.value)}>
      {children}
    </select>
  ),
  SelectTrigger: ({ id }: { id?: string }) => <span id={id} />,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: React.ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

const PREVIEW = {
  fields: ["title", "link", "dc:creator", "downloads"],
  items: [
    {
      title: "Standard title",
      "dc:creator": "Mapped title",
      link: "https://blog.example/post-1",
      downloads: "https://1fichier.com/?a https://rapidgator.net/file/b",
    },
    { title: "Second", link: "https://blog.example/post-2" },
  ],
  // Counted on the full values, whatever was cut for display.
  urlCounts: [
    { title: 0, link: 1, "dc:creator": 0, downloads: 2 },
    { title: 0, link: 1 },
  ],
  textUrlCounts: [0, 0],
};

const feed = (mapping: RssFeed["mapping"] = null) =>
  ({
    id: "f1",
    name: "My DDL feed",
    url: "https://blog.example/feed",
    type: "custom",
    enabled: true,
    extractLinks: true,
    mapping,
  }) as RssFeed;

let requests: Array<{ method: string; url: string; body: unknown }>;
let previewResponse: () => Response;

beforeEach(() => {
  toastSpy.mockReset();
  requests = [];
  previewResponse = () =>
    ({ ok: true, status: 200, json: async () => PREVIEW }) as unknown as Response;
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = getRequestUrl(input);
    requests.push({
      method: (init?.method ?? "GET").toUpperCase(),
      url,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
    });
    if (url === "/api/rss/feeds/preview") return previewResponse();
    return { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
  }) as typeof fetch;
});

function renderDialog(mapping: RssFeed["mapping"] = null) {
  const onOpenChange = vi.fn();
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <FeedMappingDialog feed={feed(mapping)} open onOpenChange={onOpenChange} />
    </QueryClientProvider>
  );
  return { onOpenChange };
}

describe("FeedMappingDialog", () => {
  it("reads the feed and previews the first items with the default mapping", async () => {
    renderDialog();
    const preview = await screen.findByTestId("mapping-preview");
    expect(requests[0]).toMatchObject({
      method: "POST",
      url: "/api/rss/feeds/preview",
      body: { url: "https://blog.example/feed" },
    });
    const first = within(screen.getByTestId("mapping-preview-item-0"));
    expect(first.getByText("Standard title")).toBeInTheDocument();
    // The default scans the usual text fields (content, description...), not a custom one.
    expect(first.getByText("0 URLs in the links field")).toBeInTheDocument();
    expect(within(preview).getAllByText("0 URLs in the links field")).toHaveLength(2);
  });

  it("updates the preview live when other fields are chosen", async () => {
    renderDialog();
    await screen.findByTestId("mapping-preview");
    const titleSelect = screen.getAllByRole("combobox")[0]!;
    fireEvent.change(titleSelect, { target: { value: "dc:creator" } });
    const first = within(screen.getByTestId("mapping-preview-item-0"));
    expect(first.getByText("Mapped title")).toBeInTheDocument();
    // An item without the chosen field falls back to the standard title, like the server does.
    expect(
      within(screen.getByTestId("mapping-preview-item-1")).getByText("Second")
    ).toBeInTheDocument();

    const linksSelect = screen.getAllByRole("combobox")[2]!;
    fireEvent.change(linksSelect, { target: { value: "link" } });
    expect(first.getByText("1 URL in the links field")).toBeInTheDocument();
  });

  it("saves the chosen mapping without an empty hoster-links field", async () => {
    const { onOpenChange } = renderDialog({ titleField: "title", linkField: "link" });
    await screen.findByTestId("mapping-preview");
    fireEvent.change(screen.getAllByRole("combobox")[0]!, { target: { value: "dc:creator" } });
    fireEvent.click(screen.getByRole("button", { name: "Save mapping" }));
    await waitFor(() =>
      expect(requests.find((r) => r.method === "PUT")).toMatchObject({
        url: "/api/rss/feeds/f1",
        body: { mapping: { titleField: "dc:creator", linkField: "link" } },
      })
    );
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("includes the hoster-links field when one is chosen, and can reset to default", async () => {
    renderDialog();
    await screen.findByTestId("mapping-preview");
    fireEvent.change(screen.getAllByRole("combobox")[2]!, { target: { value: "downloads" } });
    expect(
      within(screen.getByTestId("mapping-preview-item-0")).getByText("2 URLs in the links field")
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save mapping" }));
    await waitFor(() =>
      expect(requests.find((r) => r.method === "PUT")?.body).toEqual({
        mapping: { titleField: "title", linkField: "link", linksField: "downloads" },
      })
    );

    fireEvent.click(screen.getByRole("button", { name: "Reset to default" }));
    await waitFor(() =>
      expect(requests.filter((r) => r.method === "PUT").at(-1)?.body).toEqual({ mapping: null })
    );
  });

  it("flags items that the mapping would skip", async () => {
    previewResponse = () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({ fields: ["title"], items: [{ title: "No link here" }] }),
      }) as unknown as Response;
    renderDialog();
    expect(await screen.findByText("No link: this item would be skipped")).toBeInTheDocument();
  });

  it("shows an error and blocks saving when the feed cannot be read", async () => {
    previewResponse = () => ({ ok: false, status: 502, json: async () => ({}) }) as Response;
    renderDialog();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not read the feed");
    expect(screen.getByRole("button", { name: "Save mapping" })).toBeDisabled();
  });
});
