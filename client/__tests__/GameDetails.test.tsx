/**
 * @vitest-environment jsdom
 */
import React from "react";
import { render, screen, fireEvent, waitFor, act, within } from "@testing-library/react";
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import GameDetails from "../src/components/GameDetails";
import { Toaster } from "@/components/ui/toaster";
import { getQueryFn } from "@/lib/queryClient";

// Mocking external dependencies
vi.mock("socket.io-client", () => ({
  io: vi.fn(() => ({
    on: vi.fn(),
    off: vi.fn(),
    disconnect: vi.fn(),
    connect: vi.fn(),
    active: true,
  })),
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({
    toast: vi.fn(),
    toasts: [],
  }),
}));

vi.mock("../src/components/StatusBadge", () => ({
  __esModule: true,
  default: ({ status }: { status: string }) => <div data-testid="status-badge">{status}</div>,
  getStatusLabel: (status: string) => status,
}));

vi.mock("../src/components/GameDownloadDialog", () => ({
  default: ({ open }: { open: boolean }) =>
    open ? <div data-testid="game-download-dialog">Download Dialog</div> : null,
}));

vi.mock("@/components/ui/select", () => {
  const SelectTrigger = ({ children }: { children?: React.ReactNode }) => <>{children}</>;
  const Select = ({
    value,
    onValueChange,
    disabled,
    children,
  }: {
    value: string;
    onValueChange: (value: string) => void;
    disabled?: boolean;
    children: React.ReactNode;
  }) => {
    let id: string | undefined;
    React.Children.forEach(children, (child) => {
      if (React.isValidElement(child) && child.type === SelectTrigger) {
        id = (child.props as { id?: string }).id;
      }
    });
    return (
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(event) => onValueChange(event.target.value)}
      >
        {children}
      </select>
    );
  };
  return {
    Select,
    SelectTrigger,
    SelectValue: () => null,
    SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    SelectItem: ({ value, children }: { value: string; children: React.ReactNode }) => (
      <option value={value}>{children}</option>
    ),
  };
});

vi.mock("../src/components/GameAchievements", () => ({
  default: () => <div data-testid="game-achievements" />,
}));

vi.mock("../src/components/GameJournalTab", () => ({
  default: () => <div data-testid="game-journal-tab" />,
}));

vi.mock("lucide-react", () => ({
  RefreshCw: (props: Record<string, unknown>) => <div {...props} />,
  ArrowUpCircle: (props: Record<string, unknown>) => <div {...props} />,
  Timer: (props: Record<string, unknown>) => <div data-testid="icon-timer" {...props} />,
  Trophy: (props: Record<string, unknown>) => <div data-testid="icon-trophy" {...props} />,
  Target: (props: Record<string, unknown>) => <div data-testid="icon-target" {...props} />,
  Square: (props: Record<string, unknown>) => <div data-testid="icon-square" {...props} />,
  Music: (props: Record<string, unknown>) => <div {...props} />,
  ImagePlus: (props: Record<string, unknown>) => <div {...props} />,
  Upload: (props: Record<string, unknown>) => <div {...props} />,
  Plus: (props: Record<string, unknown>) => <div data-testid="icon-plus" {...props} />,
  Calendar: (props: Record<string, unknown>) => <div data-testid="icon-calendar" {...props} />,
  Star: (props: Record<string, unknown>) => <div data-testid="icon-star" {...props} />,
  Play: (props: Record<string, unknown>) => <div data-testid="icon-play" {...props} />,
  Monitor: (props: Record<string, unknown>) => <div data-testid="icon-monitor" {...props} />,
  Gamepad2: (props: Record<string, unknown>) => <div data-testid="icon-gamepad2" {...props} />,
  Tag: (props: Record<string, unknown>) => <div data-testid="icon-tag" {...props} />,
  Download: (props: Record<string, unknown>) => <div data-testid="icon-download" {...props} />,
  Eye: (props: Record<string, unknown>) => <div data-testid="icon-eye" {...props} />,
  EyeOff: (props: Record<string, unknown>) => <div data-testid="icon-eye-off" {...props} />,
  X: (props: Record<string, unknown>) => <div data-testid="icon-x" {...props} />,
  ExternalLink: (props: Record<string, unknown>) => (
    <div data-testid="icon-external-link" {...props} />
  ),
  UserRound: (props: Record<string, unknown>) => <div data-testid="icon-user-round" {...props} />,
  Zap: (props: Record<string, unknown>) => <div data-testid="icon-zap" {...props} />,
  TrendingUp: (props: Record<string, unknown>) => <div data-testid="icon-trending-up" {...props} />,
  Clock: (props: Record<string, unknown>) => <div data-testid="icon-clock" {...props} />,
  HardDrive: (props: Record<string, unknown>) => <div data-testid="icon-hard-drive" {...props} />,
  CheckCircle2: (props: Record<string, unknown>) => (
    <div data-testid="icon-check-circle2" {...props} />
  ),
  Loader2: (props: Record<string, unknown>) => <div data-testid="icon-loader2" {...props} />,
  AlertCircle: (props: Record<string, unknown>) => (
    <div data-testid="icon-alert-circle" {...props} />
  ),
  PauseCircle: (props: Record<string, unknown>) => (
    <div data-testid="icon-pause-circle" {...props} />
  ),
  Users: (props: Record<string, unknown>) => <div data-testid="icon-users" {...props} />,
  Building2: (props: Record<string, unknown>) => <div data-testid="icon-building2" {...props} />,
  Search: (props: Record<string, unknown>) => <div data-testid="icon-search" {...props} />,
  ThumbsUp: (props: Record<string, unknown>) => <div data-testid="icon-thumbs-up" {...props} />,
  Trash2: (props: Record<string, unknown>) => <div data-testid="icon-trash2" {...props} />,
  Info: (props: Record<string, unknown>) => <div data-testid="icon-info" {...props} />,
  Image: (props: Record<string, unknown>) => <div data-testid="icon-image" {...props} />,
  Link: (props: Record<string, unknown>) => <div data-testid="icon-link" {...props} />,
  File: (props: Record<string, unknown>) => <div data-testid="icon-file" {...props} />,
  Layers: (props: Record<string, unknown>) => <div data-testid="icon-layers" {...props} />,
  ChevronLeft: (props: Record<string, unknown>) => (
    <div data-testid="icon-chevron-left" {...props} />
  ),
  ChevronRight: (props: Record<string, unknown>) => (
    <div data-testid="icon-chevron-right" {...props} />
  ),
  RotateCw: (props: Record<string, unknown>) => <div data-testid="icon-rotate-cw" {...props} />,
  ShieldCheck: (props: Record<string, unknown>) => (
    <div data-testid="icon-shield-check" {...props} />
  ),
  BookOpen: (props: Record<string, unknown>) => <div data-testid="icon-book-open" {...props} />,
}));

vi.mock("react-icons/fa", () => ({
  FaSteam: (props: Record<string, unknown>) => <div data-testid="icon-fa-steam" {...props} />,
  FaRedditAlien: (props: Record<string, unknown>) => (
    <div data-testid="icon-fa-reddit" {...props} />
  ),
  FaDiscord: (props: Record<string, unknown>) => <div data-testid="icon-fa-discord" {...props} />,
  FaWikipediaW: (props: Record<string, unknown>) => (
    <div data-testid="icon-fa-wikipedia" {...props} />
  ),
  FaItchIo: (props: Record<string, unknown>) => <div data-testid="icon-fa-itchio" {...props} />,
  FaTwitch: (props: Record<string, unknown>) => <div data-testid="icon-fa-twitch" {...props} />,
}));

vi.mock("react-icons/si", () => ({
  SiGogdotcom: (props: Record<string, unknown>) => <div data-testid="icon-si-gog" {...props} />,
  SiEpicgames: (props: Record<string, unknown>) => <div data-testid="icon-si-epic" {...props} />,
  SiProtondb: (props: Record<string, unknown>) => <div data-testid="icon-si-protondb" {...props} />,
  SiPcgamingwiki: (props: Record<string, unknown>) => (
    <div data-testid="icon-si-pcgamingwiki" {...props} />
  ),
  SiMetacritic: (props: Record<string, unknown>) => (
    <div data-testid="icon-si-metacritic" {...props} />
  ),
  SiItchdotio: (props: Record<string, unknown>) => (
    <div data-testid="icon-si-itchdotio" {...props} />
  ),
  SiNexusmods: (props: Record<string, unknown>) => (
    <div data-testid="icon-si-nexusmods" {...props} />
  ),
}));

const mockGame = {
  id: "1",
  title: "Test Game",
  summary: "This is a test summary for the game.",
  status: "wanted",
  rating: 8.5,
  userRating: null,
  releaseDate: new Date("2023-01-01").toISOString(),
  coverUrl: "http://test.com/cover.jpg",
  genres: ["Action", "Adventure"],
  platforms: ["PC", "PS5"],
  screenshots: ["http://test.com/screen1.jpg", "http://test.com/screen2.jpg"],
  hidden: false,
  source: "manual",
} as unknown as import("@shared/schema").Game;

const createQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: { retry: false, queryFn: getQueryFn({ on401: "throw" }) },
      mutations: { retry: false },
    },
  });

// Mock fetch
global.fetch = vi.fn();

/**
 * Creates a fetch mock that routes by URL substring.
 * Defaults: known API routes return stubbed payloads, everything else → `[]`.
 * Pass overrides to replace or extend defaults for a specific test.
 */
function makeFetchMock(overrides: Record<string, unknown> = {}) {
  const defaults: Record<string, unknown> = {
    "/api/nexusmods/game-domain": { configured: false, domain: null },
    "/xrel-status": { crackTypes: [] },
  };
  const routes = { ...defaults, ...overrides };

  return (url: string) => {
    for (const [pattern, value] of Object.entries(routes)) {
      if (typeof url === "string" && url.includes(pattern)) {
        return Promise.resolve({ ok: true, json: vi.fn().mockResolvedValue(value) });
      }
    }
    return Promise.resolve({ ok: true, json: vi.fn().mockResolvedValue([]) });
  };
}

const renderComponent = (game: import("@shared/schema").Game = mockGame) => {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <GameDetails game={game} onClose={() => {}} />
      <Toaster />
    </QueryClientProvider>
  );
};

describe("GameDetails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(makeFetchMock());
  });

  it("renders game details correctly", () => {
    renderComponent();
    expect(screen.getByTestId("text-game-title-1")).toHaveTextContent("Test Game");
    expect(screen.getByTestId("text-summary-1")).toHaveTextContent(
      "This is a test summary for the game."
    );
    expect(screen.getByTestId("text-rating-1")).toHaveTextContent("8.5/10");
    expect(screen.getByTestId("text-release-date-1")).toHaveTextContent(
      new Date("2023-01-01").toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      })
    );
    expect(screen.getByTestId("img-cover-1")).toBeInTheDocument();
  });

  describe("Crack Status", () => {
    it("shows 'No known crack yet' when xREL has no matching release", async () => {
      renderComponent();
      expect(await screen.findByText("No known crack yet")).toBeInTheDocument();
    });

    it.each([
      { crackTypes: ["cracked"], badgeTexts: ["Cracked"] },
      { crackTypes: ["hypervisor"], badgeTexts: ["Hypervisor Bypass"] },
      { crackTypes: ["cracked", "hypervisor"], badgeTexts: ["Cracked", "Hypervisor Bypass"] },
    ])("shows badges for crackTypes $crackTypes", async ({ crackTypes, badgeTexts }) => {
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
        makeFetchMock({ "/xrel-status": { crackTypes } })
      );

      renderComponent();

      for (const badgeText of badgeTexts) {
        expect(await screen.findByText(badgeText)).toBeInTheDocument();
      }
    });

    it("shows an error state instead of 'No known crack yet' when the request fails", async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) => {
        if (typeof url === "string" && url.includes("/xrel-status")) {
          return Promise.resolve({ ok: false, status: 500, json: vi.fn().mockResolvedValue({}) });
        }
        return makeFetchMock()(url);
      });

      renderComponent();

      expect(await screen.findByText("Couldn't check crack status")).toBeInTheDocument();
      expect(screen.queryByText("No known crack yet")).not.toBeInTheDocument();
    });
  });

  it("renders genres and platforms", () => {
    renderComponent();
    expect(screen.getByTestId("badge-genre-action")).toBeInTheDocument();
    expect(screen.getByTestId("badge-genre-adventure")).toBeInTheDocument();
    expect(screen.getByTestId("badge-platform-pc")).toBeInTheDocument();
    expect(screen.getByTestId("badge-platform-ps5")).toBeInTheDocument();
  });

  it("renders game mode badges when the game has modes", () => {
    renderComponent({ ...mockGame, gameModes: ["Single player", "Co-operative"] });
    expect(screen.getByText("Game Modes")).toBeInTheDocument();
    expect(screen.getByTestId("badge-gamemode-single-player")).toBeInTheDocument();
    expect(screen.getByTestId("badge-gamemode-co-operative")).toBeInTheDocument();
  });

  it("hides the game modes section when modes are null or empty", () => {
    const { unmount } = renderComponent({ ...mockGame, gameModes: null });
    expect(screen.queryByText("Game Modes")).not.toBeInTheDocument();
    unmount();
    renderComponent({ ...mockGame, gameModes: [] });
    expect(screen.queryByText("Game Modes")).not.toBeInTheDocument();
  });

  it("updates and clears the automatic download target", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
      makeFetchMock({
        "/api/igdb/platforms": [
          { id: 8, name: "PlayStation 2" },
          { id: 48, name: "PlayStation 4" },
        ],
      })
    );
    renderComponent();

    const targetSelect = await screen.findByLabelText("Automatic download target");
    await screen.findByRole("option", { name: "PlayStation 2" });
    fireEvent.change(targetSelect, { target: { value: "8" } });

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        "/api/games/1/target-platform",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({
            targetPlatformId: 8,
            targetPlatformName: "PlayStation 2",
          }),
        })
      );
    });

    fireEvent.change(targetSelect, { target: { value: "default" } });
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        "/api/games/1/target-platform",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ targetPlatformId: null, targetPlatformName: null }),
        })
      );
    });
  });

  it("renders screenshots in Media tab", () => {
    renderComponent();
    // Media tab uses forceMount so screenshots are always in the DOM (hidden until tab activated)
    expect(screen.getByTestId("screenshot-0")).toBeInTheDocument();
    expect(screen.getByTestId("screenshot-1")).toBeInTheDocument();
  });

  it("counts personal screenshots in Media alongside IGDB artwork", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
      makeFetchMock({ "/screenshots": [{ id: "mine", url: "/api/screenshots/mine.png" }] })
    );
    renderComponent();
    const gallery = await screen.findByRole("region", { name: "Your screenshots" });
    expect(
      await within(gallery).findByRole("button", { name: "View screenshot 1" })
    ).toBeInTheDocument();
    const navigation = screen.getByRole("navigation", { name: "Game sections" });
    expect(within(navigation).getByRole("button", { name: /Media/ })).toHaveTextContent("3");
  });

  it("resolves personal screenshots to the saved game when opened through discovery", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
      makeFetchMock({
        "/api/games?includeHidden=true": [{ ...mockGame, igdbId: 123 }],
        "/api/games/1/screenshots": [{ id: "mine", url: "/api/screenshots/mine.png" }],
      })
    );
    renderComponent({ ...mockGame, id: "igdb-123", igdbId: 123 });
    const gallery = await screen.findByRole("region", { name: "Your screenshots" });
    expect(
      await within(gallery).findByRole("button", { name: "View screenshot 1" })
    ).toBeInTheDocument();
    expect(global.fetch).not.toHaveBeenCalledWith(
      "/api/games/igdb-123/screenshots",
      expect.anything()
    );
    const navigation = screen.getByRole("navigation", { name: "Game sections" });
    expect(within(navigation).getByRole("button", { name: /Media/ })).toHaveTextContent("3");
  });

  it("recovers a failed saved-library lookup from the discovery Media section", async () => {
    let failLookup = true;
    const success = makeFetchMock({
      "/api/games?includeHidden=true": [{ ...mockGame, igdbId: 123 }],
      "/api/games/1/screenshots": [{ id: "mine", url: "/api/screenshots/mine.png" }],
    });
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) => {
      if (url === "/api/games?includeHidden=true" && failLookup) {
        return Promise.resolve({ ok: false, status: 503, text: async () => "Unavailable" });
      }
      return success(url);
    });
    renderComponent({ ...mockGame, id: "igdb-123", igdbId: 123, screenshots: [] });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not check your saved game's screenshots."
    );
    expect(screen.queryByText("No screenshots or videos available.")).not.toBeInTheDocument();
    failLookup = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry library lookup" }));
    const gallery = await screen.findByRole("region", { name: "Your screenshots" });
    expect(
      await within(gallery).findByRole("button", { name: "View screenshot 1" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry library lookup" })).not.toBeInTheDocument();
  });

  it("does not offer personal uploads on an unsaved discovery game", () => {
    renderComponent({ ...mockGame, id: "igdb-123" });
    expect(screen.queryByRole("region", { name: "Your screenshots" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Upload screenshot")).not.toBeInTheDocument();
  });

  it("renders the video carousel above the screenshots when the game has videos", () => {
    renderComponent({
      ...mockGame,
      videos: [
        { name: "Trailer", videoId: "dQw4w9WgXcQ" },
        { name: "Gameplay", videoId: "9bZkp7q19f0" },
      ],
    });
    expect(screen.getByTestId("video-play-dQw4w9WgXcQ")).toBeInTheDocument();
    expect(screen.getByTestId("screenshot-0")).toBeInTheDocument();
  });

  it("opens the screenshot lightbox and navigates with the carousel controls", async () => {
    renderComponent();

    fireEvent.click(screen.getByTestId("screenshot-0"));

    const lightboxImage = await screen.findByTestId("screenshot-lightbox");
    expect(lightboxImage).toHaveAttribute("src", "http://test.com/screen1.jpg");
    expect(screen.getByTestId("screenshot-lightbox-counter")).toHaveTextContent("1 / 2");

    fireEvent.click(screen.getByTestId("screenshot-lightbox-next"));
    await waitFor(() => {
      expect(screen.getByTestId("screenshot-lightbox")).toHaveAttribute(
        "src",
        "http://test.com/screen2.jpg"
      );
    });
    expect(screen.getByTestId("screenshot-lightbox-counter")).toHaveTextContent("2 / 2");

    // Wraps around back to the first screenshot.
    fireEvent.click(screen.getByTestId("screenshot-lightbox-next"));
    await waitFor(() => {
      expect(screen.getByTestId("screenshot-lightbox")).toHaveAttribute(
        "src",
        "http://test.com/screen1.jpg"
      );
    });

    // Previous wraps back to the last screenshot.
    fireEvent.click(screen.getByTestId("screenshot-lightbox-prev"));
    await waitFor(() => {
      expect(screen.getByTestId("screenshot-lightbox")).toHaveAttribute(
        "src",
        "http://test.com/screen2.jpg"
      );
    });

    // Arrow keys also navigate the carousel.
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    await waitFor(() => {
      expect(screen.getByTestId("screenshot-lightbox")).toHaveAttribute(
        "src",
        "http://test.com/screen1.jpg"
      );
    });
  });

  describe("on mobile viewport (375px)", () => {
    let originalInnerWidth: number;

    beforeEach(() => {
      originalInnerWidth = window.innerWidth;
      Object.defineProperty(window, "innerWidth", {
        writable: true,
        configurable: true,
        value: 375,
      });
    });

    afterEach(() => {
      Object.defineProperty(window, "innerWidth", {
        writable: true,
        configurable: true,
        value: originalInnerWidth,
      });
    });

    it("opens the screenshot lightbox as a fullscreen sheet on mobile", async () => {
      renderComponent();

      fireEvent.click(screen.getByTestId("screenshot-0"));

      const lightboxImage = await screen.findByTestId("screenshot-lightbox");
      expect(lightboxImage).toHaveAttribute("src", "http://test.com/screen1.jpg");
      // The mobile lightbox renders as a fullscreen sheet, not the centered desktop dialog.
      expect(lightboxImage.closest(".bg-black\\/95")).toBeInTheDocument();
    });
  });

  it("opens download dialog when download button is clicked", async () => {
    renderComponent();
    const downloadButton = screen.getByTestId("button-download-game");
    fireEvent.click(downloadButton);
    await waitFor(() => {
      expect(screen.getByTestId("game-download-dialog")).toBeInTheDocument();
    });
  });

  it("handles remove game action", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true });
    renderComponent();

    const removeButton = screen.getByTestId(`button-remove-game-quick-${mockGame.id}`);
    fireEvent.click(removeButton);

    const dialog = await screen.findByRole("alertdialog");
    const confirmButton = within(dialog).getByRole("button", { name: "Remove" });
    fireEvent.click(confirmButton);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining("/api/games/1"),
        expect.objectContaining({ method: "DELETE" })
      );
    });
  });

  it("handles hide game action", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
      makeFetchMock({ "/hidden": { hidden: true } })
    );
    renderComponent();

    const hideButton = screen.getByTestId(`button-toggle-hidden-quick-${mockGame.id}`);
    fireEvent.click(hideButton);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining(`/api/games/${mockGame.id}/hidden`),
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ hidden: true }),
        })
      );
    });
  });

  it("handles unhide game action when game starts hidden", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
      makeFetchMock({ "/hidden": { hidden: false } })
    );

    const hiddenGame = { ...mockGame, hidden: true };
    renderComponent(hiddenGame);

    const unhideButton = screen.getByTestId(`button-toggle-hidden-quick-${mockGame.id}`);
    expect(unhideButton).toHaveTextContent("Unhide");
    fireEvent.click(unhideButton);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining(`/api/games/${mockGame.id}/hidden`),
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ hidden: false }),
        })
      );
    });
  });

  it("truncates long summary and expands it", () => {
    const longSummaryGame = { ...mockGame, summary: "A".repeat(300) };
    renderComponent(longSummaryGame);

    const summaryText = screen.getByTestId(`text-summary-${mockGame.id}`);
    // Summary paragraph shows truncated text; "Read more" is a sibling button
    expect(summaryText.textContent?.length).toBeLessThanOrEqual(300);

    const readMoreButton = screen.getByText("Read more");
    fireEvent.click(readMoreButton);

    expect(screen.getByText("Show less")).toBeInTheDocument();
  });

  it("suggests installed versions only from downloads that completed", async () => {
    const download = (id: string, downloadTitle: string, status: string) => ({
      id,
      gameId: "1",
      downloadTitle,
      status,
      category: "main",
    });
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
      makeFetchMock({
        "/api/games/1/downloads": [
          download("a", "Test.Game.v1.1-RUNE", "imported"),
          download("b", "Test.Game.v1.2-RUNE", "completed"),
          download("c", "Test.Game.v1.3-RUNE", "failed"),
          download("d", "Test.Game.v1.4-RUNE", "downloading"),
        ],
      })
    );

    renderComponent();

    expect(await screen.findByTestId("button-version-suggestion-v1.2")).toBeInTheDocument();
    expect(screen.getByTestId("button-version-suggestion-v1.1")).toBeInTheDocument();
    expect(screen.queryByTestId("button-version-suggestion-v1.3")).not.toBeInTheDocument();
    expect(screen.queryByTestId("button-version-suggestion-v1.4")).not.toBeInTheDocument();
  });

  it("renders the Your rating section", () => {
    renderComponent();
    // Links tab is forceMount-ed; always in DOM
    const ratingSection = screen.getByTestId("section-user-rating");
    expect(ratingSection).toBeInTheDocument();
    expect(within(ratingSection).getAllByText("Your rating").length).toBeGreaterThan(0);
  });

  it('shows "Not rated" when userRating is null', () => {
    renderComponent({ ...mockGame, userRating: null } as unknown as import("@shared/schema").Game);
    expect(screen.getByText("Not rated")).toBeInTheDocument();
  });

  it("shows numeric rating when userRating is set", () => {
    renderComponent({ ...mockGame, userRating: 8 } as unknown as import("@shared/schema").Game);
    expect(screen.getByText("4/5")).toBeInTheDocument();
  });

  it("calls the user-rating API when a star is clicked", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
      makeFetchMock({ "/user-rating": { ...mockGame, userRating: 8 } })
    );

    renderComponent();

    // Links tab is forceMount-ed; activate the tab so the button is interactive

    const rateButton = await screen.findByRole("button", { name: "Rate 4 out of 5" });
    fireEvent.click(rateButton);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining(`/api/games/${mockGame.id}/user-rating`),
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ userRating: 8 }),
        })
      );
    });
  });

  it("labels the community score as IGDB Users in the scores block", () => {
    renderComponent();
    expect(screen.getByText("IGDB Users")).toBeInTheDocument();
    expect(screen.queryByText("Rating")).not.toBeInTheDocument();
  });

  it("renders source labels for steam, api, and manual games", () => {
    const { rerender } = render(
      <QueryClientProvider client={createQueryClient()}>
        <GameDetails game={{ ...mockGame, source: "steam" }} onClose={() => {}} />
        <Toaster />
      </QueryClientProvider>
    );
    expect(screen.getAllByText("Steam Wishlist").length).toBeGreaterThan(0);

    rerender(
      <QueryClientProvider client={createQueryClient()}>
        <GameDetails game={{ ...mockGame, source: "api" }} onClose={() => {}} />
        <Toaster />
      </QueryClientProvider>
    );
    expect(screen.getAllByText("Via API").length).toBeGreaterThan(0);

    rerender(
      <QueryClientProvider client={createQueryClient()}>
        <GameDetails game={{ ...mockGame, source: "manual" }} onClose={() => {}} />
        <Toaster />
      </QueryClientProvider>
    );
    expect(screen.getAllByText("Added Manually").length).toBeGreaterThan(0);
  });

  describe("NexusMods integration", () => {
    it("shows fallback search link when Nexus Mods is not configured", async () => {
      // default beforeEach mock: configured: false, domain: null → fallback link shown
      renderComponent();

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(
          expect.stringContaining("/api/nexusmods/game-domain"),
          expect.anything()
        );
      });

      // Fallback link points to nexusmods.com search
      const nexusLink = await screen.findByRole("link", { name: /nexusmods/i });
      expect(nexusLink).toHaveAttribute(
        "href",
        expect.stringContaining("nexusmods.com/games?keyword=")
      );
    });

    it("shows direct mod link when domain is found", async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
        makeFetchMock({ "/api/nexusmods/game-domain": { configured: true, domain: "testgame" } })
      );

      renderComponent();

      const nexusLink = await screen.findByRole("link", { name: /nexusmods/i });
      expect(nexusLink).toHaveAttribute(
        "href",
        expect.stringContaining("nexusmods.com/testgame/mods/")
      );
    });

    it("hides NexusMods link when configured but no domain found", async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
        makeFetchMock({ "/api/nexusmods/game-domain": { configured: true, domain: null } })
      );

      renderComponent();

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(
          expect.stringContaining("/api/nexusmods/game-domain"),
          expect.anything()
        );
      });

      expect(screen.queryByRole("link", { name: /nexusmods/i })).not.toBeInTheDocument();
    });

    it("shows Mods tab when domain is found", async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
        makeFetchMock({ "/api/nexusmods/game-domain": { configured: true, domain: "testgame" } })
      );

      renderComponent();

      await waitFor(() => {
        expect(screen.getByTestId("nav-section-mods")).toBeInTheDocument();
      });
    });

    it("does not show Mods tab when not configured", async () => {
      renderComponent();

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(
          expect.stringContaining("/api/nexusmods/game-domain"),
          expect.anything()
        );
      });

      expect(screen.queryByTestId("nav-section-mods")).not.toBeInTheDocument();
    });
  });

  describe("Time to Beat", () => {
    it("renders a zero-hour estimate instead of hiding it as falsy", () => {
      renderComponent({
        ...mockGame,
        timeToBeatHastily: 0,
        timeToBeatNormally: 10,
        timeToBeatCompletely: null,
      } as unknown as import("@shared/schema").Game);

      const section = screen.getByTestId("section-time-to-beat");
      expect(section).toHaveTextContent("Hastily");
      expect(section).toHaveTextContent("Normally");
      expect(section).not.toHaveTextContent("Completely");
    });

    it("does not render the section when all estimates are null", () => {
      renderComponent({
        ...mockGame,
        timeToBeatHastily: null,
        timeToBeatNormally: null,
        timeToBeatCompletely: null,
      } as unknown as import("@shared/schema").Game);

      expect(screen.queryByTestId("section-time-to-beat")).not.toBeInTheDocument();
    });
  });

  describe("scoreColor branches", () => {
    it("renders without error for amber-range rating (6.0–7.4)", () => {
      renderComponent({ ...mockGame, rating: 6.5 } as unknown as import("@shared/schema").Game);
      expect(screen.getByTestId("text-game-title-1")).toBeInTheDocument();
    });

    it("renders without error for red-range rating (< 6.0)", () => {
      renderComponent({ ...mockGame, rating: 5.0 } as unknown as import("@shared/schema").Game);
      expect(screen.getByTestId("text-game-title-1")).toBeInTheDocument();
    });
  });

  describe("SourceBadge variants", () => {
    it("shows 'Steam Wishlist' badge when source is steam", () => {
      renderComponent({ ...mockGame, source: "steam" } as unknown as import("@shared/schema").Game);
      expect(screen.getByText("Steam Wishlist")).toBeInTheDocument();
    });

    it("shows 'Via API' badge when source is api", () => {
      renderComponent({ ...mockGame, source: "api" } as unknown as import("@shared/schema").Game);
      expect(screen.getByText("Via API")).toBeInTheDocument();
    });

    it("shows 'Added Manually' badge when source is manual", () => {
      renderComponent({
        ...mockGame,
        source: "manual",
      } as unknown as import("@shared/schema").Game);
      expect(screen.getByText("Added Manually")).toBeInTheDocument();
    });
  });

  describe("ProtonDB link in Links tab", () => {
    it("shows ProtonDB link when game has steamAppId", async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(makeFetchMock());
      renderComponent({
        ...mockGame,
        steamAppId: 12345,
      } as unknown as import("@shared/schema").Game);

      const protonLink = await screen.findByRole("link", { name: /protondb/i });
      expect(protonLink).toHaveAttribute("href", "https://www.protondb.com/app/12345");
    });

    it("does not show ProtonDB link when game has no steamAppId", () => {
      renderComponent({
        ...mockGame,
        steamAppId: null,
      } as unknown as import("@shared/schema").Game);
      expect(screen.queryByRole("link", { name: /protondb/i })).not.toBeInTheDocument();
    });
  });

  describe("DLC tab", () => {
    it("does not show a DLC tab when the game has no expansions", () => {
      renderComponent({ ...mockGame, expansions: [] } as unknown as import("@shared/schema").Game);
      expect(screen.queryByTestId("nav-section-dlc")).not.toBeInTheDocument();
    });

    it("lists expansions with cover, name, release year and category", () => {
      renderComponent({
        ...mockGame,
        expansions: [
          {
            id: 7,
            name: "Some Expansion",
            coverUrl: "https://example.com/cover.jpg",
            releaseDate: "2024-01-01",
            category: "dlc",
            gameType: 2,
            igdbUrl: "https://www.igdb.com/games/some-expansion",
          },
          {
            id: 8,
            name: "No Link Extra",
            coverUrl: "",
            releaseDate: "",
            category: "extra",
          },
        ],
      } as unknown as import("@shared/schema").Game);

      expect(screen.getByText("Some Expansion")).toBeInTheDocument();
      expect(screen.getByText("2024")).toBeInTheDocument();
      const link = screen.getByTestId("dlc-7");
      expect(link).toHaveAttribute("href", "https://www.igdb.com/games/some-expansion");

      expect(screen.getByText("No Link Extra")).toBeInTheDocument();
      expect(screen.getByTestId("dlc-8").tagName).not.toBe("A");
    });
  });

  describe("PCGamingWiki link", () => {
    it("links to the PCGamingWiki redirect when steamAppId is set", () => {
      renderComponent({
        ...mockGame,
        steamAppId: 12345,
      } as unknown as import("@shared/schema").Game);

      const pcgwLinks = screen.getAllByRole("link", { name: /pcgamingwiki/i });
      expect(
        pcgwLinks.some(
          (el) =>
            el.getAttribute("href") === "https://www.pcgamingwiki.com/api/redirect?steamappid=12345"
        )
      ).toBe(true);
    });
  });

  describe("Downloads tab", () => {
    it("shows empty state when no downloads exist", async () => {
      const qc = createQueryClient();
      qc.setQueryData(["/api/games/1/downloads"], []);
      render(
        <QueryClientProvider client={qc}>
          <GameDetails game={mockGame} onClose={() => {}} />
          <Toaster />
        </QueryClientProvider>
      );

      await waitFor(() => {
        expect(screen.getByText("No downloads recorded for this game.")).toBeInTheDocument();
      });
    });

    it("shows download entry with DownloadStatusIcon when downloads exist", async () => {
      const download = {
        id: "dl-1",
        downloadTitle: "Test Game-SKIDROW",
        status: "downloading",
        downloadType: "main",
        downloaderName: "qBittorrent",
        fileSize: null,
        downloadHash: "abc123",
      };
      const qc = createQueryClient();
      qc.setQueryData(["/api/games/1/downloads"], [download]);
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
        makeFetchMock({ "/api/games/1/downloads": [download] })
      );
      render(
        <QueryClientProvider client={qc}>
          <GameDetails game={mockGame} onClose={() => {}} />
          <Toaster />
        </QueryClientProvider>
      );

      await waitFor(() => {
        expect(screen.getByText("Test Game-SKIDROW")).toBeInTheDocument();
        expect(screen.getByTestId("icon-loader2")).toBeInTheDocument();
      });
    });

    it("shows aborted label and error details for failed downloads", async () => {
      const download = {
        id: "dl-2",
        downloadTitle: "Tomb Raider Chronicles-FLT",
        status: "failed",
        downloadType: "usenet",
        downloaderName: "SABnzbd",
        fileSize: null,
        downloadHash: "nzo-123",
        errorMessage: "Aborted, cannot be completed - https://sabnzbd.org/not-complete",
      };
      const qc = createQueryClient();
      qc.setQueryData(["/api/games/1/downloads"], [download]);
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
        makeFetchMock({ "/api/games/1/downloads": [download] })
      );

      render(
        <QueryClientProvider client={qc}>
          <GameDetails game={mockGame} onClose={() => {}} />
          <Toaster />
        </QueryClientProvider>
      );

      await waitFor(() => {
        expect(screen.getByText("Tomb Raider Chronicles-FLT")).toBeInTheDocument();
        expect(screen.getByText("Aborted")).toBeInTheDocument();
        expect(
          screen.getByText("Aborted, cannot be completed - https://sabnzbd.org/not-complete")
        ).toBeInTheDocument();
      });
    });
  });

  describe("Files section", () => {
    beforeEach(() => {
      // The section loads once it nears the viewport: report it as visible straight away.
      vi.stubGlobal(
        "IntersectionObserver",
        class {
          constructor(private readonly callback: (entries: unknown[], observer: unknown) => void) {}
          observe(target: Element) {
            this.callback([{ isIntersecting: true, target }], this);
          }
          unobserve() {}
          disconnect() {}
        }
      );
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("shows a loading state while files are being fetched", async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
        () => new Promise(() => {}) // never resolves
      );
      renderComponent();

      expect(await screen.findByText(/loading files/i)).toBeInTheDocument();
    });

    it("shows an error state when the files request fails", async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) => {
        if (url.includes("/api/games/1/files")) {
          return Promise.resolve({ ok: false, status: 500, json: vi.fn().mockResolvedValue({}) });
        }
        return makeFetchMock()(url);
      });
      renderComponent();

      expect(await screen.findByText(/failed to load files/i)).toBeInTheDocument();
    });

    it("shows an empty state when no files are found", async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
        makeFetchMock({ "/api/games/1/files": { files: [] } })
      );
      renderComponent();

      expect(await screen.findByText(/no files found on disk/i)).toBeInTheDocument();
    });

    it("renders a flat list when files belong to a single category", async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
        makeFetchMock({
          "/api/games/1/files": {
            files: [
              { name: "game.exe", path: "/games/game.exe", category: "main", size: 1024 },
              { name: "readme.txt", path: "/games/readme.txt", category: "main", size: 512 },
            ],
          },
        })
      );
      renderComponent();

      expect(await screen.findByText("game.exe")).toBeInTheDocument();
      expect(screen.getByText("readme.txt")).toBeInTheDocument();
      expect(screen.queryByText("Main Game")).not.toBeInTheDocument();
    });

    it("groups files by category when files span multiple categories", async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
        makeFetchMock({
          "/api/games/1/files": {
            files: [
              { name: "game.exe", path: "/games/game.exe", category: "main", size: 1024 },
              {
                name: "dlc1.pak",
                path: "/games/dlc/dlc1.pak",
                category: "dlc",
                size: 2048,
              },
            ],
          },
        })
      );
      renderComponent();

      expect(await screen.findByText("Main Game")).toBeInTheDocument();
      expect(screen.getByText("DLC & Expansions")).toBeInTheDocument();
      expect(screen.getByText("game.exe")).toBeInTheDocument();
      expect(screen.getByText("dlc1.pak")).toBeInTheDocument();
    });

    it("does not show the Files tab for discovery games", () => {
      const discoveryGame = {
        ...mockGame,
        id: "igdb-123",
      } as unknown as import("@shared/schema").Game;
      renderComponent(discoveryGame);

      expect(screen.queryByTestId("nav-section-files")).not.toBeInTheDocument();
    });
  });

  describe("Discover games (temporary igdb- id)", () => {
    const discoveryGame = {
      ...mockGame,
      id: "igdb-123",
      igdbId: 123,
    } as unknown as import("@shared/schema").Game;
    const libraryId = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const libraryGame = { ...mockGame, id: libraryId, igdbId: 123, userRating: 6 };

    type FetchCall = [string, RequestInit | undefined];
    const fetchCalls = () => (global.fetch as ReturnType<typeof vi.fn>).mock.calls as FetchCall[];
    const callsTo = (method: string, url: string) =>
      fetchCalls().filter(([u, init]) => u === url && (init?.method ?? "GET") === method);

    function mockLibrary(games: unknown[], postResponse?: unknown) {
      const base = makeFetchMock({ "/api/games?includeHidden=true": games });
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
        (url: string, init?: RequestInit) => {
          if (url === "/api/games" && init?.method === "POST") {
            return Promise.resolve({
              ok: true,
              status: 201,
              json: vi.fn().mockResolvedValue(postResponse),
            });
          }
          return base(url);
        }
      );
    }

    it("hides a game that isn't in the library by adding it as hidden", async () => {
      mockLibrary([], { ...libraryGame, hidden: true });
      renderComponent(discoveryGame);

      fireEvent.click(screen.getByTestId("button-toggle-hidden-quick-igdb-123"));

      await waitFor(() => expect(callsTo("POST", "/api/games")).toHaveLength(1));
      const body = JSON.parse(String(callsTo("POST", "/api/games")[0]![1]!.body));
      expect(body).toMatchObject({ igdbId: 123, hidden: true });
      expect(fetchCalls().some(([url]) => url.includes("igdb-123"))).toBe(false);
    });

    it("hides the library copy when the game is already tracked", async () => {
      mockLibrary([libraryGame]);
      renderComponent(discoveryGame);

      await waitFor(() => expect(callsTo("GET", "/api/games?includeHidden=true")).toHaveLength(1));
      // Wait for the library list to land: the rating shows the library value.
      expect(await screen.findByText("3/5")).toBeInTheDocument();
      fireEvent.click(screen.getByTestId("button-toggle-hidden-quick-igdb-123"));

      await waitFor(() =>
        expect(callsTo("PATCH", `/api/games/${libraryId}/hidden`)).toHaveLength(1)
      );
      expect(callsTo("POST", "/api/games")).toHaveLength(0);
    });

    it("offers no Remove button for a game that isn't in the library", async () => {
      mockLibrary([]);
      renderComponent(discoveryGame);

      await waitFor(() => expect(callsTo("GET", "/api/games?includeHidden=true")).toHaveLength(1));
      expect(screen.queryByTestId("button-remove-game-quick-igdb-123")).not.toBeInTheDocument();
    });

    it("removes the library copy without touching files", async () => {
      mockLibrary([libraryGame]);
      renderComponent(discoveryGame);

      fireEvent.click(await screen.findByTestId("button-remove-game-quick-igdb-123"));
      const dialog = await screen.findByRole("alertdialog");
      fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));

      await waitFor(() =>
        expect(callsTo("DELETE", `/api/games/${libraryId}?deleteFiles=false`)).toHaveLength(1)
      );
    });

    it("adds an untracked game to the library before saving its rating", async () => {
      mockLibrary([], libraryGame);
      renderComponent(discoveryGame);

      fireEvent.click(await screen.findByRole("button", { name: "Rate 4 out of 5" }));

      await waitFor(() =>
        expect(callsTo("PATCH", `/api/games/${libraryId}/user-rating`)).toHaveLength(1)
      );
      const body = JSON.parse(String(callsTo("POST", "/api/games")[0]![1]!.body));
      expect(body).toMatchObject({ igdbId: 123, status: "wanted" });
    });
  });

  describe("soundtrack sources", () => {
    const owned = { ...mockGame, status: "owned", libraryPath: null } as typeof mockGame;
    const asked = (path: string) =>
      (global.fetch as ReturnType<typeof vi.fn>).mock.calls.some(([url]) =>
        String(url).endsWith(path)
      );

    it("asks for no music once soundtracks are switched off", async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
        makeFetchMock({ "/api/settings/soundtrack": { enabled: false } })
      );
      renderComponent(owned);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(asked("/music")).toBe(false);
      expect(screen.queryByRole("heading", { name: "Soundtrack" })).not.toBeInTheDocument();
    });

    it("sends nothing to Spotify on a cached answer once soundtracks are switched off", async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
        makeFetchMock({ "/api/settings/soundtrack": { enabled: false } })
      );
      const queryClient = createQueryClient();
      queryClient.setQueryData(["music", owned.id], { configured: false, album: null, tracks: [] });
      render(
        <QueryClientProvider client={queryClient}>
          <GameDetails game={owned} onClose={() => {}} />
        </QueryClientProvider>
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(asked("/spotify")).toBe(false);
    });

    it("asks Spotify once the music server has nothing", async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
        makeFetchMock({ "/music": { configured: false, album: null, tracks: [] } })
      );
      renderComponent(owned);
      await waitFor(() => expect(asked("/spotify")).toBe(true));
      expect(await screen.findByText(/paste a youtube/i)).toBeInTheDocument();
    });

    it("keeps the title from Spotify when the game folder cannot be read", async () => {
      const routes = makeFetchMock({ "/music": { configured: false, album: null, tracks: [] } });
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) =>
        /\/games\/[^/]+\/soundtrack$/.test(String(url))
          ? Promise.resolve(new Response('{"error":"unreadable"}', { status: 500 }))
          : routes(url)
      );
      renderComponent({ ...owned, libraryPath: "/games/x" });
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(asked("/spotify")).toBe(false);
      expect(screen.queryByText(/paste a youtube/i)).not.toBeInTheDocument();
      expect(screen.getByText("Could not read the soundtrack in the game folder.")).toBeVisible();
    });

    it("keeps the title from Spotify when the music server fails", async () => {
      const routes = makeFetchMock();
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) =>
        String(url).endsWith("/music")
          ? Promise.resolve(new Response('{"error":"down"}', { status: 502 }))
          : routes(url)
      );
      renderComponent(owned);
      expect(await screen.findByText(/soundtrack from your music server/i)).toBeInTheDocument();
      expect(asked("/spotify")).toBe(false);
      expect(screen.queryByText(/paste a youtube/i)).not.toBeInTheDocument();
    });

    it("keeps the album picker, and Spotify out, when the chosen album cannot be loaded", async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
        makeFetchMock({
          "/music": { configured: true, album: null, tracks: [], lookupFailed: true },
        })
      );
      renderComponent(owned);
      expect(
        await screen.findByText("Could not load the album chosen from your music server.")
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Choose album" })).toBeInTheDocument();
      expect(asked("/spotify")).toBe(false);
      expect(screen.queryByText(/paste a youtube/i)).not.toBeInTheDocument();
    });

    it("says so when Spotify fails after it last answered that nothing is connected", async () => {
      const routes = makeFetchMock({ "/music": { configured: false, album: null, tracks: [] } });
      let answers = 0;
      (global.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) => {
        if (!String(url).endsWith("/spotify")) return routes(url);
        answers += 1;
        return Promise.resolve(
          answers === 1
            ? new Response('{"connected":false,"album":null,"tracks":[]}')
            : new Response('{"error":"down"}', { status: 502 })
        );
      });
      const client = createQueryClient();
      render(
        <QueryClientProvider client={client}>
          <GameDetails game={owned} onClose={() => {}} />
        </QueryClientProvider>
      );
      await waitFor(() =>
        expect(client.getQueryData(["music", owned.id, "spotify"])).toBeDefined()
      );
      await client.refetchQueries({ queryKey: ["music", owned.id, "spotify"] });
      expect(answers).toBe(2);
      expect(await screen.findByRole("button", { name: /retry/i })).toBeInTheDocument();
    });
  });

  describe("page layout", () => {
    it("calls onClose from the Back button", () => {
      const onClose = vi.fn();
      render(
        <QueryClientProvider client={createQueryClient()}>
          <GameDetails game={mockGame} onClose={onClose} />
          <Toaster />
        </QueryClientProvider>
      );
      fireEvent.click(screen.getByTestId("button-back"));
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("shows every section on one page with a jump bar instead of tabs", () => {
      renderComponent();
      expect(screen.queryByRole("tab")).not.toBeInTheDocument();
      expect(screen.getByRole("navigation", { name: /game sections/i })).toBeInTheDocument();
      for (const name of [/^overview/i, /^downloads/i, /^journal/i, /^media/i, /files on disk/i]) {
        expect(screen.getByRole("heading", { level: 2, name })).toBeInTheDocument();
      }
    });
  });
});
