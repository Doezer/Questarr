/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import "@testing-library/jest-dom";
import GameShelf, { casesPerShelf, chunkIntoShelves } from "../src/components/GameShelf";
import GameGrid from "../src/components/GameGrid";
import type { Game } from "@shared/schema";

vi.mock("wouter", () => ({ useLocation: () => ["/", vi.fn()] }));

function makeGame(id: string, coverUrl: string | null = "https://img/c.jpg"): Game {
  return { id, title: `Game ${id}`, coverUrl } as unknown as Game;
}

describe("shelf helpers", () => {
  it("fits cases to the width and respects the column cap", () => {
    expect(casesPerShelf(0, 6)).toBe(4);
    expect(casesPerShelf(300, 6)).toBe(2);
    expect(casesPerShelf(1200, 6)).toBe(6);
    expect(casesPerShelf(1200, 20)).toBe(10);
  });

  it("splits games into shelves", () => {
    expect(chunkIntoShelves([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunkIntoShelves([], 3)).toEqual([]);
  });
});

describe("GameShelf", () => {
  it("renders a link to each game, with a title label when there is no cover", () => {
    render(<GameShelf games={[makeGame("a"), makeGame("b", null)]} />);
    expect(screen.getByRole("link", { name: "Game a" })).toHaveAttribute("href", "/games/a");
    expect(screen.getByTestId("shelf-case-b")).toHaveTextContent("Game b");
    expect(screen.getByTestId("shelf-case-a")).not.toHaveTextContent("Game a");
  });

  it("is used by GameGrid in shelf mode", () => {
    render(<GameGrid games={[makeGame("a")]} viewMode="shelf" />);
    expect(screen.getByTestId("shelf-case-a")).toBeInTheDocument();
  });
});
