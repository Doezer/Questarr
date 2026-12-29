/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "../src/components/ui/tooltip";
import PlatformBadges from "../src/components/PlatformBadges";

describe("PlatformBadges", () => {
  it("renders nothing for a game without platforms", () => {
    const { container } = render(
      <TooltipProvider>
        <PlatformBadges platforms={[]} gameId="g1" />
      </TooltipProvider>
    );
    expect(container).toBeEmptyDOMElement();
    const nullCase = render(
      <TooltipProvider>
        <PlatformBadges platforms={null} gameId="g2" />
      </TooltipProvider>
    );
    expect(nullCase.container).toBeEmptyDOMElement();
  });

  it("lists the highlighted platform first and counts the rest", () => {
    render(
      <TooltipProvider>
        <PlatformBadges
          platforms={["PC (Microsoft Windows)", "Nintendo Switch", "PlayStation 5"]}
          highlight="Nintendo Switch"
          gameId="g3"
        />
      </TooltipProvider>
    );
    expect(screen.getByText("Switch")).toBeInTheDocument();
    expect(screen.queryByText("PC")).not.toBeInTheDocument();
    expect(screen.getByText("+2")).toBeInTheDocument();
    expect(screen.getByRole("group")).toHaveAttribute(
      "aria-label",
      "Platforms: Nintendo Switch, PC (Microsoft Windows), PlayStation 5"
    );
  });
});
