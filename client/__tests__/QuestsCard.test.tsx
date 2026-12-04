import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import QuestsCard from "@/components/QuestsCard";

vi.mock("@/lib/queryClient", () => ({
  apiRequest: vi.fn(async () => ({
    json: async () => ({
      enabled: true,
      current: [
        {
          id: "1",
          kind: "backlog_cleanup",
          period: "week",
          periodStart: "2026-11-30",
          progress: 1,
          target: 1,
          status: "completed",
          gameTitle: null,
        },
        {
          id: "2",
          kind: "monthly_finisher",
          period: "month",
          periodStart: "2026-12-01",
          progress: 0,
          target: 3,
          status: "active",
          gameTitle: null,
        },
      ],
      history: [],
      medals: [],
      backlogProgress: { completed: 2, total: 10, percent: 20 },
    }),
  })),
}));

function renderCard(props: { defaultCollapsed?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <QuestsCard {...props} />
    </QueryClientProvider>
  );
}

describe("QuestsCard collapse", () => {
  beforeEach(() => localStorage.clear());

  it("is open by default and toggles with aria-expanded", async () => {
    renderCard();
    const toggle = await screen.findByTestId("quests-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("quests-summary")).toHaveTextContent("1/2 done · Backlog 20%");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("quest-monthly_finisher")).not.toBeVisible();
  });

  it("starts collapsed when asked and remembers the choice", async () => {
    const first = renderCard({ defaultCollapsed: true });
    const toggle = await screen.findByTestId("quests-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(localStorage.getItem("questarr.quests.collapsed.playing")).toBe("false")
    );
    first.unmount();
    renderCard({ defaultCollapsed: true });
    expect(await screen.findByTestId("quests-toggle")).toHaveAttribute("aria-expanded", "true");
  });
});
