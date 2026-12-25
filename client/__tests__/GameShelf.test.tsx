/** @vitest-environment jsdom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, it, expect, vi } from "vitest";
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

describe("GameShelf virtualization", () => {
  type Callback = (entries: Partial<IntersectionObserverEntry>[]) => void;
  const observers: { callback: Callback; options?: IntersectionObserverInit }[] = [];

  class FakeObserver {
    constructor(callback: Callback, options?: IntersectionObserverInit) {
      observers.push({ callback, options });
    }
    observe() {}
    disconnect() {}
  }

  afterEach(() => {
    observers.length = 0;
    vi.unstubAllGlobals();
  });

  const manyGames = Array.from({ length: 20 }, (_, i) => makeGame(`g${i}`));
  const report = (index: number, isIntersecting: boolean) =>
    act(() => observers[index]?.callback([{ isIntersecting }]));
  // Shelves of 4: the first three mount at once, so shelf 3 starts as a spacer.
  const row = (index: number) => screen.getAllByTestId("shelf-row")[index]!;

  it("observes against the nearest scrolling ancestor", () => {
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    const { container } = render(
      <div className="scroller" style={{ overflowY: "auto" }}>
        <GameShelf games={manyGames} />
      </div>
    );
    const scroller = container.querySelector(".scroller");
    expect(observers.length).toBe(5);
    expect(observers.every((o) => o.options?.root === scroller)).toBe(true);
  });

  it("keeps a row mounted while it holds focus and hides it once focus leaves", () => {
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    render(<GameShelf games={manyGames} />);
    const firstCase = screen.getByTestId("shelf-case-g0");
    firstCase.focus();
    report(0, false);
    expect(row(0)).toHaveAttribute("data-mounted", "true");

    fireEvent.blur(firstCase, { relatedTarget: document.body });
    expect(row(0)).toHaveAttribute("data-mounted", "false");
  });

  it("hides an unfocused row that leaves the viewport", () => {
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    render(<GameShelf games={manyGames} />);
    report(1, false);
    expect(row(1)).toHaveAttribute("data-mounted", "false");
    report(1, true);
    expect(row(1)).toHaveAttribute("data-mounted", "true");
  });
});
