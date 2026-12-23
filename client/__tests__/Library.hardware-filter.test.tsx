/** @vitest-environment jsdom */
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import Library from "@/components/Library";
import type { Game } from "@shared/schema";
import { createTestQueryClient, getRequestUrl } from "./test-utils";

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

vi.mock("@/hooks/use-hidden-mutation", () => ({
  useHiddenMutation: () => ({ mutate: vi.fn() }),
}));

vi.mock("@/hooks/use-download-summary", () => ({
  useDownloadSummary: () => ({}),
}));

vi.mock("@/hooks/use-view-controls", () => ({
  useViewControls: () => ({
    viewMode: "grid",
    setViewMode: vi.fn(),
    listDensity: "comfortable",
    setListDensity: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-local-storage-state", () => ({
  useLocalStorageState: <T,>(_key: string, initial: T) => {
    const [value, setValue] = React.useState(initial);
    return [value, setValue] as const;
  },
}));

vi.mock("@/components/GameFilterPills", () => ({ default: () => <div /> }));
vi.mock("@/components/GameGrid", async () => {
  const { HardwareCardBadge } = await import("@/components/HardwareCheck");
  return {
    default: ({ games }: { games: Game[] }) => (
      <ul>
        {games.map((game) => (
          <li key={game.title}>
            {game.title}
            <HardwareCardBadge game={game} />
          </li>
        ))}
      </ul>
    ),
  };
});
vi.mock("@/components/AddGameModal", () => ({ default: () => null }));
vi.mock("@/components/PendingImportsCard", () => ({ default: () => null }));

vi.mock("@/components/ui/tooltip", () => ({
  TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  Tooltip: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

// Render Select items inline so the dropdown contents can be asserted without
// driving Radix's portal/pointer behaviour.
vi.mock("@/components/ui/select", () => {
  const SelectContext = React.createContext<(value: string) => void>(() => {});
  return {
    Select: ({
      children,
      onValueChange,
    }: {
      children: React.ReactNode;
      onValueChange: (value: string) => void;
    }) => <SelectContext.Provider value={onValueChange}>{children}</SelectContext.Provider>,
    SelectTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    SelectValue: () => <span />,
    SelectContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    SelectItem: ({ value, children }: { value: string; children: React.ReactNode }) => {
      const onValueChange = React.useContext(SelectContext);
      return (
        <button type="button" onClick={() => onValueChange(value)}>
          {children}
        </button>
      );
    },
  };
});

const game = (title: string, ramMb: number) => ({
  id: title,
  title,
  status: "owned",
  steamAppId: 1,
  userRating: null,
  addedAt: "2026-01-01",
  systemRequirements: {
    steamAppId: 1,
    minimum: { os: null, cpu: null, gpu: null, vramMb: null, diskMb: null, notes: null, ramMb },
    recommended: null,
  },
});

const GAMES = [game("Runs fine", 4096), game("Too heavy", 65536)];
const PROFILES = [
  { id: "a", name: "Laptop", ramMb: 16384, isDefaultFilter: true },
  { id: "b", name: "Workstation", ramMb: 131072, isDefaultFilter: false },
];

async function renderLibrary(profiles: unknown[]) {
  const fetchStub = vi.fn(async (url: RequestInfo | URL) => {
    const u = getRequestUrl(url);
    const body = u.includes("/api/games") ? GAMES : u.includes("/api/settings") ? {} : [];
    const json = u.includes("/api/hardware-profiles") ? profiles : body;
    return { ok: true, json: async () => json } as Response;
  });
  vi.stubGlobal("fetch", fetchStub);
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <Library />
    </QueryClientProvider>
  );
  fireEvent.click(await screen.findByRole("button", { name: /toggle filters/i }));
  await screen.findByText("Too heavy");
}

describe("Library hardware filter", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("hides games the selected profile cannot run, and follows the profile picked", async () => {
    await renderLibrary(PROFILES);

    fireEvent.click(await screen.findByRole("button", { name: "Should run" }));
    await waitFor(() => expect(screen.queryByText("Too heavy")).not.toBeInTheDocument());
    expect(screen.getByText("Runs fine")).toBeInTheDocument();
    expect(screen.getByText("Should run on Laptop")).toBeInTheDocument();
    expect(screen.getByTitle("Laptop: Meets minimum (estimate)")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Workstation" }));
    expect(await screen.findByText("Too heavy")).toBeInTheDocument();
    expect(screen.getAllByTitle("Workstation: Meets minimum (estimate)")).toHaveLength(2);
  });

  it("offers no hardware filter or sort without a profile", async () => {
    await renderLibrary([]);

    expect(screen.queryByText("Hardware fit")).not.toBeInTheDocument();
    expect(screen.queryByText("Hardware Fit")).not.toBeInTheDocument();
  });
});
