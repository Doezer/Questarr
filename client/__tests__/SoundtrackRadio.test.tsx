// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import * as queryClientLib from "@/lib/queryClient";
import { SoundtrackPlayerProvider } from "@/lib/soundtrack-player";
import SoundtrackRadio from "@/components/SoundtrackRadio";
import SoundtrackMiniPlayer from "@/components/SoundtrackMiniPlayer";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

const api = vi.spyOn(queryClientLib, "apiRequest");
const item = (n: number) => ({
  source: "local",
  gameId: "g1",
  gameTitle: "Hades",
  track: { id: `t${n}`, title: `Track ${n}`, folder: "OST", format: "mp3", size: 1 },
});
const reply = (items: unknown[]) => ({ json: async () => ({ items }) }) as Response;

function start() {
  render(
    <SoundtrackPlayerProvider>
      <SoundtrackRadio games={[]} />
      <SoundtrackMiniPlayer />
    </SoundtrackPlayerProvider>
  );
  fireEvent.click(screen.getByRole("button", { name: "Soundtrack radio" }));
  fireEvent.click(screen.getByRole("button", { name: "Start radio" }));
}

beforeEach(() => {
  api.mockReset();
  toast.mockClear();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
});
afterEach(() => vi.mocked(HTMLMediaElement.prototype.play).mockRestore());

describe("Soundtrack radio", () => {
  it("plays a batch and fetches the next one before it runs out", async () => {
    api
      .mockResolvedValueOnce(reply([item(1), item(2)]))
      .mockResolvedValueOnce(reply([item(3), item(4), item(5), item(6)]));
    start();
    await screen.findByText("Track 1");
    expect(screen.getByText("Radio · Hades")).toBeInTheDocument();
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
    expect(api).toHaveBeenLastCalledWith("GET", "/api/radio?status=all&genre=");
    fireEvent.click(screen.getByRole("button", { name: "Next track" }));
    fireEvent.click(screen.getByRole("button", { name: "Next track" }));
    expect(await screen.findByText("Track 3")).toBeInTheDocument();
  });

  it("says so when there is no music", async () => {
    api.mockResolvedValue(reply([]));
    start();
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Nothing to play" }))
    );
  });
});
