/** @vitest-environment jsdom */
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import * as queryClientLib from "@/lib/queryClient";
import YouTubeSoundtrack from "@/components/YouTubeSoundtrack";

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

const local = vi.hoisted(() => ({ playing: false, toggle: vi.fn() }));
vi.mock("@/lib/soundtrack-player", () => ({ useOptionalSoundtrackPlayer: () => local }));

const reply = (link: unknown) => ({ json: async () => ({ link }) }) as unknown as Response;
const api = vi.spyOn(queryClientLib, "apiRequest");

const tree = (client: QueryClient) => (
  <QueryClientProvider client={client}>
    <YouTubeSoundtrack gameId="g1" gameTitle="Hades" />
  </QueryClientProvider>
);
const show = () => render(tree(new QueryClient()));

beforeEach(() => {
  api.mockReset();
  local.playing = false;
});
afterEach(cleanup);

describe("YouTube soundtrack", () => {
  it("saves a pasted link and loads the player only on a click", async () => {
    api.mockImplementation(async (method) =>
      reply(method === "PUT" ? { videoId: "dQw4w9WgXcQ" } : null)
    );
    show();

    const input = await screen.findByLabelText(/Paste a YouTube/);
    fireEvent.change(input, { target: { value: "https://youtu.be/dQw4w9WgXcQ" } });
    fireEvent.click(screen.getByRole("button", { name: "Save link" }));

    const play = await screen.findByRole("button", { name: "Play from YouTube" });
    expect(document.querySelector("iframe")).toBeNull();
    fireEvent.click(play);
    expect(screen.getByTitle("Hades soundtrack on YouTube")).toHaveAttribute(
      "src",
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0"
    );
  });

  it("removes a saved link", async () => {
    api.mockImplementation(async (method) =>
      reply(method === "DELETE" ? null : { videoId: "dQw4w9WgXcQ" })
    );
    show();

    fireEvent.click(await screen.findByRole("button", { name: "Remove YouTube link" }));

    expect(await screen.findByLabelText(/Paste a YouTube/)).toBeInTheDocument();
  });

  it("unloads the video when the game's own soundtrack starts again", async () => {
    api.mockImplementation(async () => reply({ videoId: "dQw4w9WgXcQ" }));
    local.playing = true;
    const client = new QueryClient();
    const view = render(tree(client));

    fireEvent.click(await screen.findByRole("button", { name: "Play from YouTube" }));
    expect(local.toggle).toHaveBeenCalled();
    // Still reading as playing right after the click must not unload it.
    expect(document.querySelector("iframe")).not.toBeNull();

    local.playing = false;
    view.rerender(tree(client));
    local.playing = true;
    view.rerender(tree(client));
    expect(document.querySelector("iframe")).toBeNull();
  });
});
