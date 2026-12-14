/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestQueryClient } from "./test-utils";
import { ItchLibraryImport } from "../src/components/ItchLibraryImport";
import { ApiError } from "@/lib/queryClient";
import type { ItchLibraryJobView } from "@shared/itch-library";

const apiRequest = vi.hoisted(() => vi.fn());
vi.mock("@/lib/queryClient", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  apiRequest,
}));

const games = [
  { itchGameId: 1, title: "Alpha", alreadyTracked: false },
  { itchGameId: 2, title: "Beta", alreadyTracked: true },
];
let configured = false;
let job: ItchLibraryJobView | null = null;
let saveError: Error | null = null;

function setup() {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <ItchLibraryImport />
    </QueryClientProvider>
  );
}

describe("itch.io import", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    configured = false;
    job = null;
    saveError = null;
    apiRequest.mockImplementation(async (method: string, path: string, body?: unknown) => {
      if (path === "/api/itch") return { json: async () => ({ configured }) };
      if (path === "/api/itch/credentials") {
        if (saveError) throw saveError;
        configured = Boolean((body as { apiKey: string }).apiKey);
        return { json: async () => ({ configured }) };
      }
      if (path.endsWith("/current")) return { json: async () => ({ job }) };
      if (method === "POST") {
        job = {
          id: "job",
          state: "completed",
          total: 1,
          processed: 1,
          added: 1,
          duplicates: 0,
          skipped: 0,
          failed: 0,
          canRetry: false,
          completedIds: (body as { gameIds: number[] }).gameIds,
          recentResults: [],
        };
        return { json: async () => ({ job }) };
      }
      return { json: async () => ({ games }) };
    });
  });
  afterEach(cleanup);

  it("keeps preview disabled until a key is saved, then imports the selection", async () => {
    setup();
    const preview = await screen.findByRole("button", { name: "Preview owned games" });
    expect(preview).toBeDisabled();

    fireEvent.change(screen.getByLabelText("itch.io API key"), {
      target: { value: "k".repeat(20) },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    await screen.findByRole("button", { name: "Remove key" });
    expect(apiRequest).toHaveBeenCalledWith("PUT", "/api/itch/credentials", {
      apiKey: "k".repeat(20),
    });

    // Saving a key remounts the panel, so find the button again.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Preview owned games" })).toBeEnabled()
    );
    fireEvent.click(screen.getByRole("button", { name: "Preview owned games" }));
    await screen.findByText("2 games on itch.io · 1 selected");
    fireEvent.click(screen.getByRole("button", { name: "Import selected (1)" }));
    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith("POST", "/api/itch/library/import/jobs", {
        gameIds: [1],
      })
    );
    await screen.findByText("Import complete");
  });

  it("removes the key and shows a rejected key", async () => {
    configured = true;
    setup();
    fireEvent.click(await screen.findByRole("button", { name: "Remove key" }));
    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith("PUT", "/api/itch/credentials", { apiKey: "" })
    );
    saveError = new ApiError(400, "itch.io refused the API key.");
    fireEvent.change(screen.getByLabelText("itch.io API key"), {
      target: { value: "k".repeat(20) },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("itch.io refused the API key.");
  });
});
