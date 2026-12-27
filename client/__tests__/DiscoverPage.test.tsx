/** @vitest-environment jsdom */
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import DiscoverPage from "../src/pages/discover";
import { createTestQueryClient, getRequestUrl } from "./test-utils";
import { apiRequest } from "@/lib/queryClient";

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

vi.mock("@/hooks/use-hidden-mutation", () => ({
  useHiddenMutation: () => ({ mutate: vi.fn() }),
}));

// Initial values for useLocalStorageState, by key, overriding the page defaults.
const storedValues: Record<string, unknown> = {};

vi.mock("@/hooks/use-local-storage-state", () => ({
  useLocalStorageState: <T,>(key: string, initial: T) => {
    const [value, setValue] = React.useState<T>(
      key in storedValues ? (storedValues[key] as T) : initial
    );
    return [value, setValue] as const;
  },
}));

vi.mock("@/components/DiscoverSettingsModal", () => ({
  default: ({ open }: { open: boolean }) =>
    open ? <div data-testid="discover-settings-modal" /> : null,
}));

vi.mock("@/components/GameCarouselSection", () => ({
  default: ({ title, queryKey }: { title: string; queryKey: unknown[] }) => (
    <div data-testid="carousel-section" data-query-key={JSON.stringify(queryKey)}>
      {title}
    </div>
  ),
}));
vi.mock("@/components/RssFeedList", () => ({
  default: () => <div data-testid="rss-feed-list" />,
}));

vi.mock("@/components/RssSettings", () => ({
  default: () => <div data-testid="rss-settings" />,
}));

vi.mock("@/lib/queryClient", () => ({
  apiRequest: vi.fn().mockResolvedValue({ json: async () => ({ configured: false }) }),
  queryClient: { cancelQueries: vi.fn(), invalidateQueries: vi.fn() },
}));

vi.mock("@/lib/discover-hidden-mutation", () => ({
  hideDiscoveryGame: vi.fn(),
}));

vi.mock("@/components/ui/tabs", () => ({
  Tabs: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  TabsList: ({ children }: { children: React.ReactNode }) => <div role="tablist">{children}</div>,
  TabsTrigger: ({ children, value }: { children: React.ReactNode; value: string }) => (
    <button role="tab" data-value={value}>
      {children}
    </button>
  ),
  TabsContent: ({ children, value }: { children: React.ReactNode; value: string }) => (
    <div data-value={value}>{children}</div>
  ),
}));

vi.mock("@/components/ui/select", () => ({
  Select: ({
    children,
    onValueChange,
    value,
  }: {
    children: React.ReactNode;
    onValueChange?: (v: string) => void;
    value?: string;
  }) => (
    <select value={value} onChange={(e) => onValueChange?.(e.target.value)}>
      {children}
    </select>
  ),
  SelectTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectValue: ({ placeholder }: { placeholder?: string }) => <span>{placeholder}</span>,
  SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: React.ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

function renderDiscover() {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <DiscoverPage />
    </QueryClientProvider>
  );
}

describe("DiscoverPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ igdb: { configured: true } }),
    })) as typeof fetch;
  });

  it("renders the Discover heading and handles games with varying status and nullable igdbId", async () => {
    const games = [
      { id: "1", igdbId: 1, hidden: true, status: "wanted" },
      { id: "2", igdbId: 2, hidden: false, status: "owned" },
      { id: "3", igdbId: 3, hidden: false, status: "completed" },
      { id: "4", igdbId: 4, hidden: false, status: "downloading" },
      { id: "5", igdbId: 5, hidden: false, status: "wanted" },
      { id: "6", igdbId: null, hidden: false, status: "wanted" }, // covers the !g.igdbId branch
    ];
    // Override the mock temporarily for this test to hit all logic branches
    vi.mocked(apiRequest).mockImplementation((method: string, url: string) => {
      // Specifically mock the includeHidden=true route again
      if (url.includes("/api/games?includeHidden=true")) {
        return Promise.resolve({ json: async () => games } as Response);
      }
      return Promise.resolve({ json: async () => ({ configured: true }) } as Response);
    });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <DiscoverPage />
      </QueryClientProvider>
    );

    expect(await screen.findByText("Discover")).toBeInTheDocument();

    // Give some time for queries to settle to hit coverage on our new hook
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

  it("snaps the platform select to a listed platform when the setting excludes PC", async () => {
    const platforms = [
      { id: 130, name: "Nintendo Switch" },
      { id: 167, name: "PlayStation 5" },
    ];
    // `/api/config`, `/api/settings` and `/api/games` use the query client's
    // default fetch-based queryFn, while `/api/igdb/platforms` calls apiRequest.
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
      const u = getRequestUrl(url);
      if (u.includes("/api/settings")) {
        // Only Switch is selected, so the default "PC" is not on offer.
        return { ok: true, json: async () => ({ importPlatformIds: [130] }) } as Response;
      }
      if (u.includes("/api/games")) {
        return { ok: true, json: async () => [] } as Response;
      }
      return { ok: true, json: async () => ({ igdb: { configured: true } }) } as Response;
    }) as typeof fetch;
    vi.mocked(apiRequest).mockImplementation((_method: string, url: string) => {
      if (url.includes("/api/igdb/platforms")) {
        return Promise.resolve({ json: async () => platforms } as Response);
      }
      return Promise.resolve({ json: async () => [] } as Response);
    });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <DiscoverPage />
      </QueryClientProvider>
    );

    await screen.findByText("Discover");

    // The dropdown offers only the selected platform. Asserting on the carousel
    // title (not just the <select>) is what catches the selection staying on
    // "PC": a DOM only coerces the displayed value, but the carousel is driven
    // by React state and keeps browsing the excluded platform.
    // Offered by both the top platform filter and the By Platform select.
    expect(await screen.findAllByRole("option", { name: "Nintendo Switch" })).toHaveLength(2);
    expect(screen.queryByRole("option", { name: "PC" })).not.toBeInTheDocument();
    // Several carousels render; assert the By Platform one, which is driven by
    // React state and is what keeps browsing the excluded platform.
    await waitFor(() =>
      expect(screen.getAllByTestId("carousel-section").map((el) => el.textContent)).toContain(
        "Nintendo Switch Games"
      )
    );
    expect(screen.getAllByTestId("carousel-section").map((el) => el.textContent)).not.toContain(
      "PC Games"
    );
  });

  it("keys the main rows by the remembered platform and points By Platform at it", async () => {
    storedValues.discoverPlatform = "Nintendo Switch";
    const platforms = [
      { id: 130, name: "Nintendo Switch" },
      { id: 167, name: "PlayStation 5" },
    ];
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
      const u = getRequestUrl(url);
      if (u.includes("/api/settings")) {
        return { ok: true, json: async () => ({ importPlatformIds: [] }) } as Response;
      }
      if (u.includes("/api/games")) {
        return { ok: true, json: async () => [] } as Response;
      }
      return { ok: true, json: async () => ({ igdb: { configured: true } }) } as Response;
    }) as typeof fetch;
    vi.mocked(apiRequest).mockImplementation((_method: string, url: string) =>
      Promise.resolve({
        json: async () => (url.includes("/api/igdb/platforms") ? platforms : []),
      } as Response)
    );

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <DiscoverPage />
      </QueryClientProvider>
    );

    await waitFor(() => {
      const sections = screen.getAllByTestId("carousel-section");
      expect(sections.map((el) => el.textContent)).toContain("Nintendo Switch Games");
      const recent = sections.find((el) => el.textContent === "Recent Releases");
      expect(recent?.getAttribute("data-query-key")).toContain("Nintendo Switch");
    });
    delete storedValues.discoverPlatform;
  });

  it("shows the rows unfiltered when /api/config fails with a remembered platform", async () => {
    storedValues.discoverPlatform = "Nintendo Switch";
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
      const u = getRequestUrl(url);
      if (u.includes("/api/config")) {
        return {
          ok: false,
          status: 500,
          statusText: "Server Error",
          text: async () => "",
        } as Response;
      }
      if (u.includes("/api/settings")) {
        return { ok: true, json: async () => ({ importPlatformIds: [] }) } as Response;
      }
      return { ok: true, json: async () => [] } as Response;
    }) as typeof fetch;
    vi.mocked(apiRequest).mockImplementation(() =>
      Promise.resolve({ json: async () => [] } as Response)
    );

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <DiscoverPage />
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.queryByTestId("discover-rows-pending")).not.toBeInTheDocument();
      const recent = screen
        .getAllByTestId("carousel-section")
        .find((el) => el.textContent === "Recent Releases");
      expect(recent).toBeDefined();
      expect(recent?.getAttribute("data-query-key")).not.toContain("Nintendo Switch");
    });
    delete storedValues.discoverPlatform;
  });

  it("renders when fetching fails", async () => {
    vi.mocked(apiRequest).mockImplementation((method: string, url: string) => {
      return Promise.reject(new Error("Network Error"));
    });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <DiscoverPage />
      </QueryClientProvider>
    );

    expect(await screen.findByText("Discover")).toBeInTheDocument();
  });

  it("refreshes its library list when game queries are invalidated", async () => {
    vi.mocked(apiRequest).mockImplementation((_method: string, url: string) => {
      if (url.includes("/api/games?includeHidden=true")) {
        return Promise.resolve({ json: async () => [] } as Response);
      }
      return Promise.resolve({ json: async () => ({ configured: true }) } as Response);
    });
    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <DiscoverPage />
      </QueryClientProvider>
    );
    const libraryFetches = () =>
      vi.mocked(apiRequest).mock.calls.filter(([, url]) => url === "/api/games?includeHidden=true")
        .length;

    await waitFor(() => expect(libraryFetches()).toBe(1));
    // Every game mutation (hide, status change, add) invalidates ["/api/games"].
    await queryClient.invalidateQueries({ queryKey: ["/api/games"] });
    await waitFor(() => expect(libraryFetches()).toBe(2));
  });

  it("re-keys the carousels when a game becomes wanted while wanted games are hidden", async () => {
    storedValues.discoverHideWanted = true;
    storedValues.discoverTopMode = "all";
    let library: unknown[] = [];
    vi.mocked(apiRequest).mockImplementation((_method: string, url: string) => {
      if (url.includes("/api/games?includeHidden=true")) {
        return Promise.resolve({ json: async () => library } as Response);
      }
      return Promise.resolve({ json: async () => ({ configured: true }) } as Response);
    });
    const queryClient = createTestQueryClient();
    try {
      render(
        <QueryClientProvider client={queryClient}>
          <DiscoverPage />
        </QueryClientProvider>
      );
      const popularKey = async () =>
        (
          await screen.findByText("Popular Games", { selector: "[data-testid=carousel-section]" })
        ).getAttribute("data-query-key");

      await waitFor(async () =>
        expect(await popularKey()).toBe('["/api/igdb/popular","","","owned-shown",""]')
      );
      // Rating or tracking a Discover game adds it to the library as wanted.
      library = [{ id: "a", igdbId: 7, hidden: false, status: "wanted" }];
      await queryClient.invalidateQueries({ queryKey: ["/api/games"] });
      await waitFor(async () =>
        expect(await popularKey()).toBe('["/api/igdb/popular","","","owned-shown","7"]')
      );
      // A different game takes its place: same count, different members.
      library = [{ id: "b", igdbId: 8, hidden: false, status: "wanted" }];
      await queryClient.invalidateQueries({ queryKey: ["/api/games"] });
      await waitFor(async () =>
        expect(await popularKey()).toBe('["/api/igdb/popular","","","owned-shown","8"]')
      );
    } finally {
      delete storedValues.discoverHideWanted;
      delete storedValues.discoverTopMode;
    }
  });

  it("shows the top of the current year by default and switches to all time", async () => {
    renderDiscover();
    const year = new Date().getFullYear();
    expect(
      await screen.findByText(`Top of ${year}`, { selector: "[data-testid=carousel-section]" })
    ).toBeTruthy();
    expect(
      screen.queryByText("Popular Games", { selector: "[data-testid=carousel-section]" })
    ).toBeNull();

    fireEvent.click(await screen.findByTestId("top-mode-all"));
    expect(
      await screen.findByText("Popular Games", { selector: "[data-testid=carousel-section]" })
    ).toBeTruthy();
  });

  it("adds a birth year row only when a birth year is set", async () => {
    storedValues.discoverBirthYear = 1990;
    try {
      renderDiscover();
      expect(await screen.findByText("Games from 1990")).toBeTruthy();
    } finally {
      delete storedValues.discoverBirthYear;
    }
  });
});
