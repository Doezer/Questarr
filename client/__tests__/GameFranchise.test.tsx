/** @vitest-environment jsdom */
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestQueryClient } from "./test-utils";
import GameFranchise from "../src/components/GameFranchise";

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

const apiRequest = vi.hoisted(() => vi.fn());
vi.mock("@/lib/queryClient", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, apiRequest };
});

const game = (igdbId: number, title: string, year = "2011") => ({
  id: `igdb-${igdbId}`,
  igdbId,
  title,
  coverUrl: "",
  releaseDate: `${year}-05-01`,
  platforms: ["PC (Microsoft Windows)"],
});

let groups: unknown[] = [];
let library: unknown[] = [];

function renderFranchise() {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <GameFranchise igdbId={1} />
    </QueryClientProvider>
  );
}

describe("GameFranchise", () => {
  beforeEach(() => {
    groups = [
      {
        name: "Series",
        games: [game(2, "Two"), game(3, "Three"), game(4, "Four")],
      },
    ];
    library = [
      { id: "l-3", igdbId: 3, status: "wanted", hidden: false },
      { id: "l-4", igdbId: 4, status: "owned", hidden: true },
    ];
    apiRequest.mockReset();
    apiRequest.mockImplementation(async (method: string, url: string) => {
      if (method === "GET" && url.includes("/franchise")) return { json: async () => groups };
      if (method === "GET") return { json: async () => library };
      return { json: async () => ({ id: "new" }) };
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("shows each game's state and counts the missing ones", async () => {
    renderFranchise();
    expect(await screen.findByText("Two")).toBeInTheDocument();
    expect(screen.getByText("Wishlist")).toBeInTheDocument();
    expect(screen.getByText("Hidden")).toBeInTheDocument();
    expect(screen.getByText(/1 game is not in your library yet/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add all missing (1)" })).toBeInTheDocument();
  });

  it("adds every missing game to the wishlist after confirmation", async () => {
    renderFranchise();
    fireEvent.click(await screen.findByRole("button", { name: "Add all missing (1)" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add 1 to wishlist" }));
    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith(
        "POST",
        "/api/games",
        expect.objectContaining({ igdbId: 2, status: "wanted" })
      )
    );
  });

  it("says so when everything is already in the library", async () => {
    library = [2, 3, 4].map((n) => ({ id: `l-${n}`, igdbId: n, status: "owned", hidden: false }));
    renderFranchise();
    expect(await screen.findByText(/already in your library/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Add all missing/ })).not.toBeInTheDocument();
  });

  it("collapses long groups behind a show-all button", async () => {
    groups = [
      { name: "A", games: Array.from({ length: 8 }, (_, i) => game(10 + i, `Game ${i}`)) },
      { name: "B", games: [game(30, "Other")] },
    ];
    library = [];
    renderFranchise();
    expect(await screen.findByText("Game 0")).toBeInTheDocument();
    expect(screen.queryByText("Game 7")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "B" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show all 8" }));
    expect(screen.getByText("Game 7")).toBeInTheDocument();
  });

  it("ignores a response that is not a list of groups", async () => {
    groups = { id: "igdb-1" } as unknown as unknown[];
    const { container } = renderFranchise();
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("renders nothing without franchise games", async () => {
    groups = [];
    const { container } = renderFranchise();
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
