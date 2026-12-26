/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, expect, it } from "vitest";
import PlatformBadges from "../src/components/PlatformBadges";

describe("PlatformBadges", () => {
  it("renders nothing for a game without platforms", () => {
    const { container } = render(<PlatformBadges platforms={[]} gameId="g1" />);
    expect(container).toBeEmptyDOMElement();
    const nullCase = render(<PlatformBadges platforms={null} gameId="g2" />);
    expect(nullCase.container).toBeEmptyDOMElement();
  });

  it("lists the highlighted platform first and counts the rest", () => {
    render(
      <PlatformBadges
        platforms={["PC (Microsoft Windows)", "Nintendo Switch", "PlayStation 5"]}
        highlight="Nintendo Switch"
        gameId="g3"
      />
    );
    expect(screen.getByText("Switch")).toBeInTheDocument();
    expect(screen.queryByText("PC")).not.toBeInTheDocument();
    expect(screen.getByText("+2")).toBeInTheDocument();
  });
});
