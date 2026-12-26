/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestQueryClient } from "./test-utils";
import { LibraryImportSettings } from "../src/components/LibraryImportSettings";

const apiRequest = vi.hoisted(() => vi.fn());
vi.mock("@/lib/queryClient", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  apiRequest,
}));

describe("library import card", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiRequest.mockImplementation(async (_method: string, path: string) => {
      if (path === "/api/gog/library") {
        return {
          json: async () => ({
            games: [
              { gogProductId: 10, title: "Hades", alreadyTracked: false },
              { gogProductId: 11, title: "Celeste", alreadyTracked: true },
            ],
          }),
        };
      }
      if (path.endsWith("/jobs/current")) return { json: async () => ({ job: null }) };
      return { json: async () => ({ configured: false }) };
    });
  });
  afterEach(cleanup);

  it("shows one card with a tab for Steam, itch.io and GOG, and previews GOG games", async () => {
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <LibraryImportSettings />
      </QueryClientProvider>
    );
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(1);
    for (const name of ["Steam", "itch.io", "GOG"]) {
      expect(screen.getByRole("tab", { name })).toBeTruthy();
    }
    fireEvent.mouseDown(screen.getByRole("tab", { name: "GOG" }), { button: 0 });
    fireEvent.click(screen.getByRole("tab", { name: "GOG" }));
    const gog = await screen.findByRole("region", { name: "Import owned GOG games" });
    expect(gog.textContent).toContain("Settings → Achievements → GOG");
    const buttons = screen.getAllByRole("button", { name: "Preview owned games" });
    fireEvent.click(buttons[buttons.length - 1]!);
    await waitFor(() => expect(screen.getByText("Hades")).toBeTruthy());
    expect(apiRequest).toHaveBeenCalledWith("GET", "/api/gog/library");
  });
});
