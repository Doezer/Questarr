import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Wrapped } from "@shared/wrapped";
import { buildWrappedCards, defaultWrappedYear } from "@/pages/wrapped";

const base: Wrapped = {
  year: 2026,
  hasData: true,
  play: {
    totalMinutes: 0,
    sessionCount: 0,
    activeDays: 0,
    longestSession: null,
    longestStreakDays: 0,
    topGames: [],
    topGenres: [],
    topPlatforms: [],
    perMonth: new Array<number>(12).fill(0),
    busiestMonth: null,
    favoriteHour: null,
  },
  library: { added: 0, completed: 0, completedGames: [], ratedCount: 0, topRated: [] },
  achievements: { gamesWithUnlocks: 0, rarest: null },
  playerType: "Steady Player",
};

describe("buildWrappedCards", () => {
  it("only has the intro and summary for a year without play data", () => {
    expect(buildWrappedCards(base).map((c) => c.id)).toEqual(["intro", "summary"]);
  });

  it("uses the cover of the game a card is about", () => {
    const game = (id: string) => ({ id, title: id, coverUrl: `https://img/${id}.jpg` });
    const cards = buildWrappedCards({
      ...base,
      play: {
        ...base.play,
        totalMinutes: 60,
        topGames: [game("a"), game("b")],
        topGenres: [{ name: "RPG", minutes: 1 }],
      },
      library: { ...base.library, added: 1, completed: 1, completedGames: [game("c")] },
    });
    const cover = (id: string) => cards.find((c) => c.id === id)?.cover;
    expect(cover("intro")).toBe("https://img/a.jpg");
    expect(cover("summary")).toBe("https://img/a.jpg");
    expect(cover("taste")).toBe("https://img/b.jpg");
    expect(cover("library")).toBe("https://img/c.jpg");
  });

  it("keeps the plain gradient when no game has a cover", () => {
    expect(buildWrappedCards(base).every((c) => !c.cover)).toBe(true);
  });

  it("says the achievement history is incomplete", () => {
    const cards = buildWrappedCards({
      ...base,
      achievements: { gamesWithUnlocks: 2, rarest: { name: "Rare", percent: 1.5 } },
    });
    const card = cards.find((c) => c.id === "achievements");
    expect(card).toBeDefined();
    render(<div>{card?.body}</div>);
    expect(screen.getByText(/only each game's latest unlock date/i)).toBeTruthy();
    expect(screen.getByText(/all time/i)).toBeTruthy();
  });

  it("explains the achievement limit on the summary when no unlocks matched", () => {
    const cards = buildWrappedCards({
      ...base,
      hasData: true,
      achievements: { gamesWithUnlocks: 0, rarest: null },
    });
    const summary = cards.find((c) => c.id === "summary");
    render(<div>{summary?.body}</div>);
    expect(screen.getByText(/does not store achievement history per year/i)).toBeTruthy();
  });

  it("leaves the summary note out when unlocks matched", () => {
    const cards = buildWrappedCards({
      ...base,
      achievements: { gamesWithUnlocks: 2, rarest: null },
    });
    const summary = cards.find((c) => c.id === "summary");
    render(<div>{summary?.body}</div>);
    expect(screen.queryByText(/does not store achievement history per year/i)).toBeNull();
  });
});

describe("defaultWrappedYear", () => {
  it("shows the previous year during January", () => {
    expect(defaultWrappedYear(new Date(2027, 0, 5))).toBe(2026);
    expect(defaultWrappedYear(new Date(2026, 5, 5))).toBe(2026);
  });
});

describe("WrappedPage empty state", () => {
  it("explains the achievement history limit when the year has no data", async () => {
    vi.resetModules();
    vi.doMock("@/lib/queryClient", () => ({
      apiRequest: vi.fn().mockResolvedValue({ json: async () => ({ ...base, hasData: false }) }),
    }));
    vi.doMock("@/hooks/use-viewer-zone", () => ({ useViewerZone: () => ({ search: "tz=0" }) }));
    vi.doMock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: "u1", username: "u" } }) }));
    vi.doMock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
    const { default: WrappedPage } = await import("@/pages/wrapped");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <WrappedPage />
      </QueryClientProvider>
    );
    expect(await screen.findByText(/not stored per year/i)).toBeTruthy();
    vi.doUnmock("@/lib/queryClient");
  });
});

describe("WrappedPage story controls", () => {
  afterEach(() => cleanup());

  const renderPage = async () => {
    vi.resetModules();
    vi.doMock("@/lib/queryClient", () => ({
      apiRequest: vi.fn().mockResolvedValue({ json: async () => base }),
    }));
    vi.doMock("@/hooks/use-viewer-zone", () => ({ useViewerZone: () => ({ search: "tz=0" }) }));
    vi.doMock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: "u1", username: "u" } }) }));
    vi.doMock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
    const { default: WrappedPage } = await import("@/pages/wrapped");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <WrappedPage />
      </QueryClientProvider>
    );
    return screen.findByRole("button", { name: "Next card" });
  };

  it("a quick tap on the right zone goes to the next card", async () => {
    const next = await renderPage();
    fireEvent.pointerDown(next);
    fireEvent.pointerUp(next);
    fireEvent.click(next, { detail: 1 });
    expect(await screen.findByLabelText(/card 2 of 2/)).toBeTruthy();
  });

  it("releasing a long press only resumes and keeps the card", async () => {
    const next = await renderPage();
    const now = Date.now();
    const spy = vi.spyOn(Date, "now").mockReturnValue(now);
    fireEvent.pointerDown(next);
    spy.mockReturnValue(now + 600);
    fireEvent.pointerUp(next);
    fireEvent.click(next, { detail: 1 });
    spy.mockRestore();
    expect(screen.getByLabelText(/card 1 of 2/)).toBeTruthy();
  });
});

describe("WrappedPage keyboard and motion", () => {
  it("lets keyboard users pause the story", async () => {
    vi.resetModules();
    vi.doMock("@/lib/queryClient", () => ({
      apiRequest: vi.fn().mockResolvedValue({ json: async () => base }),
    }));
    vi.doMock("@/hooks/use-viewer-zone", () => ({ useViewerZone: () => ({ search: "tz=0" }) }));
    vi.doMock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: "u1", username: "u" } }) }));
    vi.doMock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
    const { default: WrappedPage } = await import("@/pages/wrapped");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <WrappedPage />
      </QueryClientProvider>
    );
    const pause = await screen.findByRole("button", { name: "Pause story" });
    fireEvent.click(pause);
    expect(screen.getByRole("button", { name: "Play story" }).getAttribute("aria-pressed")).toBe(
      "true"
    );
    cleanup();
  });
});
