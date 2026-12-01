/** @vitest-environment jsdom */
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "../src/components/ui/tooltip";
import CalendarPage from "../src/pages/calendar";
import { createTestQueryClient, getRequestUrl } from "./test-utils";

vi.mock("@/components/GameDownloadDialog", () => ({
  default: ({ open, game }: { open: boolean; game: { title: string } | null }) =>
    open && game ? <div data-testid="calendar-download-dialog">Download {game.title}</div> : null,
}));

vi.mock("@/lib/queryClient", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    apiRequest: vi.fn(async () => ({
      json: async () => ({ igdb: { configured: true } }),
    })),
  };
});

vi.mock("@/components/ui/select", () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value: string;
    onValueChange: (value: string) => void;
    children: React.ReactNode;
  }) => (
    <select
      aria-label="Calendar view"
      value={value}
      onChange={(e) => onValueChange(e.target.value)}
    >
      {children}
    </select>
  ),
  SelectTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: React.ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

const baseGame = {
  id: "game-1",
  title: "Space Quest",
  releaseDate: "2026-06-02",
  status: "wanted",
  releaseStatus: "released",
  coverUrl: null,
  genres: ["Adventure"],
  summary: "A space adventure",
};

function renderPage() {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <TooltipProvider>
        <CalendarPage />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function createJsonResponse(data: unknown): Response {
  return {
    ok: true,
    json: async () => data,
  } as Response;
}

function mockGamesFetch(games: unknown[]) {
  globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
    if (getRequestUrl(url).includes("/api/games")) {
      return createJsonResponse(games);
    }

    return createJsonResponse({});
  });
}

describe("CalendarPage", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-05-29T12:00:00Z"));
    vi.clearAllMocks();
    mockGamesFetch([]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the IGDB setup prompt when configuration is missing", async () => {
    const { apiRequest } = await import("@/lib/queryClient");
    vi.mocked(apiRequest).mockResolvedValueOnce(
      createJsonResponse({ igdb: { configured: false } })
    );

    renderPage();

    expect(await screen.findByText("IGDB Configuration Required")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Go to Settings" })).toBeInTheDocument();
  });

  it("shows the empty state when there are no wanted games", async () => {
    renderPage();

    expect(
      await screen.findByText("No games in your wishlist. Add games to track their release dates.")
    ).toBeInTheDocument();
  });

  it("filters displayed games and renders the undated year section", async () => {
    mockGamesFetch([
      baseGame,
      { ...baseGame, id: "game-2", title: "Mystery Year", releaseDate: "2026-12-31" },
      { ...baseGame, id: "game-3", title: "Owned Game", status: "owned" },
    ]);

    renderPage();

    expect(
      await screen.findByText((content) => content.includes("No Release Date"))
    ).toBeInTheDocument();
    expect(screen.getByText("Mystery Year")).toBeInTheDocument();

    fireEvent.change(screen.getByRole("textbox", { name: "Filter games..." }), {
      target: { value: "space" },
    });

    await waitFor(() => {
      expect(screen.getByText("Space Quest")).toBeInTheDocument();
      expect(screen.queryByText("Mystery Year")).not.toBeInTheDocument();
    });
  });

  it("greys out past months and past releases in the year view", async () => {
    mockGamesFetch([
      { ...baseGame, id: "game-5", title: "April Game", releaseDate: "2026-04-10" },
      { ...baseGame, id: "game-6", title: "Early May Game", releaseDate: "2026-05-03" },
      { ...baseGame, id: "game-7", title: "June Game", releaseDate: "2026-06-02" },
      { ...baseGame, id: "game-8", title: "Datetime Game", releaseDate: "2026-05-10T12:00:00Z" },
    ]);

    renderPage();

    const aprilGame = await screen.findByText("April Game");
    const aprilCard = screen.getByRole("heading", { name: "April" }).closest(".bg-card");
    const juneCard = screen.getByRole("heading", { name: "June" }).closest(".bg-card");

    expect(aprilCard).toHaveClass("opacity-50");
    expect(juneCard).not.toHaveClass("opacity-50");
    // Inside a past month the card is already dimmed, so its badges stay as-is.
    expect(aprilGame.closest("button")).not.toHaveClass("opacity-50");
    expect(screen.getByText("Early May Game").closest("button")).toHaveClass("opacity-50");
    expect(screen.getByText("June Game").closest("button")).not.toHaveClass("opacity-50");
    expect(screen.getByText("Datetime Game").closest("button")).toHaveClass("opacity-50");
    expect(aprilCard).toHaveTextContent(
      new Date("2026-04-10").toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      })
    );

    expect(juneCard).toHaveTextContent(
      new Date("2026-06-02").toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      })
    );
  });

  it("switches to week view and opens the download dialog from a visible game", async () => {
    mockGamesFetch([{ ...baseGame, id: "game-4", title: "Week Hero", releaseDate: "2026-05-29" }]);

    renderPage();

    fireEvent.change(await screen.findByRole("combobox", { name: "Calendar view" }), {
      target: { value: "week" },
    });

    const [gameButton] = await screen.findAllByRole("button", { name: /Week Hero/i });
    fireEvent.click(gameButton);

    expect(await screen.findByTestId("calendar-download-dialog")).toHaveTextContent(
      "Download Week Hero"
    );
  });

  it("shows month view mobile day details when a day with releases is tapped", async () => {
    mockGamesFetch([{ ...baseGame, id: "game-5", title: "Month Hero", releaseDate: "2026-05-29" }]);

    renderPage();

    fireEvent.change(await screen.findByRole("combobox", { name: "Calendar view" }), {
      target: { value: "month" },
    });

    await waitFor(() => {
      expect(screen.queryByText("Loading calendar...")).not.toBeInTheDocument();
    });

    const dayButton = Array.from(document.querySelectorAll("button.cursor-pointer")).find((node) =>
      node.textContent?.includes("29")
    ) as HTMLButtonElement | undefined;

    expect(dayButton).toBeDefined();
    const dayCell = dayButton?.parentElement as HTMLDivElement | null;

    expect(dayCell).not.toBeNull();
    fireEvent.click(dayButton!);

    await waitFor(() => {
      expect(dayCell?.className).toContain("border-primary/60");
      expect(dayCell?.className).toContain("bg-primary/5");
      expect(
        screen.getByText(
          new Date("2026-05-29").toLocaleDateString(undefined, {
            weekday: "long",
            month: "long",
            day: "numeric",
            timeZone: "UTC",
          })
        )
      ).toBeInTheDocument();
    });

    fireEvent.click(dayButton!);

    await waitFor(() => {
      expect(dayCell?.className).not.toContain("border-primary/60");
      expect(dayCell?.className).not.toContain("bg-primary/5");
    });
  });
});
