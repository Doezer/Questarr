import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import ReleaseStatusBadges from "@/components/ReleaseStatusBadges";

describe("ReleaseStatusBadges", () => {
  it("renders nothing without a marker", () => {
    const { container } = render(<ReleaseStatusBadges grabbed={null} version={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the grabbed state and the version marker with their explanations", () => {
    render(<ReleaseStatusBadges grabbed="downloaded" version="maybe_newer" />);
    expect(screen.getByText("Downloaded")).toHaveAttribute(
      "title",
      "This release was already downloaded for this game"
    );
    expect(screen.getByText("Maybe newer")).toHaveAttribute(
      "title",
      expect.stringContaining("update badge")
    );
  });

  it("shows a single marker on its own", () => {
    render(<ReleaseStatusBadges grabbed={null} version="newer" />);
    expect(screen.getByText("Newer")).toBeInTheDocument();
    expect(screen.queryByText("Downloaded")).not.toBeInTheDocument();
  });
});
