import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import DiscoverJumpBar from "@/components/DiscoverJumpBar";
import DiscoverHero from "@/components/DiscoverHero";
import type { Game } from "@shared/schema";

describe("DiscoverJumpBar", () => {
  it("scrolls the matching section into view when a chip is pressed", () => {
    const scrollIntoView = vi.fn();
    const section = document.createElement("section");
    section.id = "discover-quiz";
    section.scrollIntoView = scrollIntoView;
    document.body.appendChild(section);

    try {
      render(
        <DiscoverJumpBar
          targets={[
            { id: "discover-top", label: "Top" },
            { id: "discover-quiz", label: "Quiz" },
          ]}
        />
      );
      fireEvent.click(screen.getByRole("button", { name: "Quiz" }));
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
    } finally {
      section.remove();
    }
  });
});

describe("DiscoverHero", () => {
  const game = {
    id: "g1",
    title: "Pick One",
    genres: ["Roguelike"],
    releaseDate: "2026-05-01",
  } as Game;

  it("shows the reason and adds the game to the wishlist", () => {
    const onTrackGame = vi.fn();
    render(
      <DiscoverHero
        game={game}
        reason="Because you rated Hades 9/10"
        onTrackGame={onTrackGame}
        onSeeMore={() => {}}
      />
    );
    expect(screen.getByText(/Because you rated Hades 9\/10/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("hero-add"));
    expect(onTrackGame).toHaveBeenCalledWith(game);
  });

  it("offers a Details button next to the wishlist action", () => {
    render(<DiscoverHero game={game} onTrackGame={() => {}} onSeeMore={() => {}} />);
    expect(screen.getByTestId("hero-details")).toBeTruthy();
  });
});
