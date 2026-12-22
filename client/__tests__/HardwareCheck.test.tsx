/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import HardwareCheckPanel, { HardwareCardBadge } from "@/components/HardwareCheck";
import type { Game } from "@shared/schema";
import { parseSteamPcRequirements } from "@shared/system-requirements";

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

const game = {
  id: "g1",
  steamAppId: 7,
  systemRequirements: parseSteamPcRequirements(
    { minimum: "<li>Memory: 8 GB RAM</li><li>Graphics: GeForce GTX 1060</li>" },
    7
  ),
} as unknown as Game;

const profile = (gpuName: string) => ({ id: "p1", name: "Desktop", gpuName, ramMb: 16384 });

function renderWith(ui: React.ReactElement, profiles: unknown[]) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["/api/hardware-profiles"], profiles);
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe("hardware check UI", () => {
  it("shows the default profile's verdict on a cover", () => {
    renderWith(<HardwareCardBadge game={game} />, [profile("RTX 3060")]);
    expect(screen.getByTestId("badge-hardware-g1")).toHaveTextContent("Meets minimum");
  });

  it("keeps the cover clear when it cannot tell", () => {
    renderWith(<HardwareCardBadge game={game} />, [profile("Mystery chip")]);
    expect(screen.queryByTestId("badge-hardware-g1")).not.toBeInTheDocument();
  });

  it("breaks the verdict down per part on the details page", () => {
    renderWith(<HardwareCheckPanel game={game} />, [profile("GTX 660")]);
    expect(screen.getByText("Below minimum")).toBeInTheDocument();
    expect(screen.getByText("GPU: below")).toBeInTheDocument();
    expect(screen.getByText("RAM: minimum")).toBeInTheDocument();
  });

  it("points to Settings when there is no profile", () => {
    renderWith(<HardwareCheckPanel game={game} />, []);
    expect(screen.getByText(/Add a hardware profile in Settings/)).toBeInTheDocument();
  });
});
