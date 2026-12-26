/** @vitest-environment jsdom */
import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { vi, describe, it, expect, beforeEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ManualGameForm from "../src/components/ManualGameForm";

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

const apiFetch = vi.fn();
vi.mock("@/lib/queryClient", () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));

function renderForm(props: Partial<React.ComponentProps<typeof ManualGameForm>> = {}) {
  const onAdded = vi.fn();
  const onBack = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ManualGameForm
        initialTitle="Obscure Game"
        platforms={[]}
        onAdded={onAdded}
        onBack={onBack}
        {...props}
      />
    </QueryClientProvider>
  );
  return { onAdded, onBack };
}

describe("ManualGameForm", () => {
  beforeEach(() => apiFetch.mockReset());

  it("prefills the title and posts a game without an IGDB id", async () => {
    apiFetch.mockResolvedValue({ ok: true, status: 201, json: async () => ({ id: "g1" }) });
    const { onAdded } = renderForm();
    expect(screen.getByTestId("input-manual-title")).toHaveValue("Obscure Game");
    fireEvent.change(screen.getByTestId("input-manual-release-date"), {
      target: { value: "2001-02-03" },
    });
    fireEvent.click(screen.getByTestId("button-manual-add"));
    await waitFor(() => expect(onAdded).toHaveBeenCalled());
    const [url, init] = apiFetch.mock.calls[0] as [string, { body: string }];
    expect(url).toBe("/api/games");
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({
      title: "Obscure Game",
      source: "manual",
      releaseDate: "2001-02-03",
    });
    expect(body.igdbId).toBeUndefined();
  });

  it("disables Add while the title is blank", () => {
    renderForm({ initialTitle: "  " });
    expect(screen.getByTestId("button-manual-add")).toBeDisabled();
  });

  it("shows an inline warning on a duplicate and stays open", async () => {
    apiFetch.mockResolvedValue({ ok: false, status: 409, json: async () => ({}) });
    const { onAdded } = renderForm();
    fireEvent.click(screen.getByTestId("button-manual-add"));
    expect(await screen.findByRole("alert")).toHaveTextContent("already in your library");
    expect(onAdded).not.toHaveBeenCalled();
  });

  it("goes back", () => {
    const { onBack } = renderForm();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onBack).toHaveBeenCalled();
  });
});
