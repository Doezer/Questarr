import { describe, it, expect } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { GameCaseCover } from "@/components/GameCaseCover";

const base = {
  id: "g1",
  title: "Test Game",
  coverUrl: "https://example.com/c.jpg",
  summary: "A summary.",
  screenshots: ["https://example.com/s1.jpg"],
  gameModes: ["Single player"],
  genres: ["RPG"],
  platforms: ["PC"],
  ageRatings: ["PEGI 16", "ESRB M"],
};

describe("GameCaseCover", () => {
  it("flips between front and back", () => {
    render(<GameCaseCover game={base} />);
    const inner = screen.getByTestId("case-inner-g1");
    expect(inner.dataset.flipped).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Show back of case" }));
    expect(inner.dataset.flipped).toBe("true");
    expect(screen.getByRole("button", { name: "Show front of case" })).toBeTruthy();
  });

  it("shows age ratings on the back", () => {
    render(<GameCaseCover game={base} />);
    fireEvent.click(screen.getByRole("button", { name: "Show back of case" }));
    const back = within(screen.getByTestId("case-back-g1"));
    expect(back.getByText("PEGI 16")).toBeTruthy();
    expect(back.getByText("ESRB M")).toBeTruthy();
  });

  it("hides sections without data", () => {
    render(
      <GameCaseCover
        game={{
          ...base,
          summary: null,
          screenshots: null,
          gameModes: null,
          genres: null,
          ageRatings: null,
        }}
      />
    );
    expect(screen.queryByText(/Modes:/)).toBeNull();
    expect(screen.queryByText("A summary.")).toBeNull();
  });
});
