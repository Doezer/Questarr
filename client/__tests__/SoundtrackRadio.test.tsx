// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import type { ReactNode } from "react";
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import * as queryClientLib from "@/lib/queryClient";
import { SoundtrackPlayerProvider, useSoundtrackPlayer } from "@/lib/soundtrack-player";
import SoundtrackRadio from "@/components/SoundtrackRadio";
import SoundtrackMiniPlayer from "@/components/SoundtrackMiniPlayer";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

const api = vi.spyOn(queryClientLib, "apiRequest");
const radio = vi.fn();
const item = (n: number) => ({
  source: "local",
  gameId: "g1",
  gameTitle: "Hades",
  track: { id: `t${n}`, title: `Track ${n}`, folder: "OST", format: "mp3", size: 1 },
});
const reply = (items: unknown[]) => ({ json: async () => ({ items }) }) as Response;

async function start(extra?: ReactNode) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SoundtrackPlayerProvider>
        <SoundtrackRadio />
        <SoundtrackMiniPlayer />
        {extra}
      </SoundtrackPlayerProvider>
    </QueryClientProvider>
  );
  fireEvent.click(await screen.findByRole("button", { name: "Soundtrack radio" }));
  fireEvent.click(screen.getByRole("button", { name: "Start radio" }));
}

beforeEach(() => {
  api.mockReset();
  radio.mockReset();
  api.mockImplementation((_method, url) =>
    url.startsWith("/api/radio")
      ? radio(url)
      : Promise.resolve({ json: async () => [] } as unknown as Response)
  );
  toast.mockClear();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
});
// Unmount first: an effect still pending would otherwise call jsdom's own play(), which returns nothing.
afterEach(() => {
  cleanup();
  vi.mocked(HTMLMediaElement.prototype.play).mockRestore();
});

describe("Soundtrack radio", () => {
  it("plays a batch and fetches the next one before it runs out", async () => {
    radio
      .mockResolvedValueOnce(reply([item(1), item(2)]))
      .mockResolvedValueOnce(reply([item(3), item(4), item(5), item(6)]));
    await start();
    await screen.findByText("Track 1");
    expect(screen.getByText("Radio · Hades")).toBeInTheDocument();
    await waitFor(() => expect(radio).toHaveBeenCalledTimes(2));
    expect(radio).toHaveBeenLastCalledWith("/api/radio?status=all&genre=");
    fireEvent.click(screen.getByRole("button", { name: "Next track" }));
    fireEvent.click(screen.getByRole("button", { name: "Next track" }));
    expect(await screen.findByText("Track 3")).toBeInTheDocument();
  });

  it("says so when there is no music", async () => {
    radio.mockResolvedValue(reply([]));
    await start();
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Nothing to play" }))
    );
  });

  const endTrack = () => fireEvent.ended(document.querySelector("audio") as HTMLAudioElement);

  it("plays a batch that arrives after the last track ended", async () => {
    let deliver: (res: Response) => void = () => {};
    radio
      .mockResolvedValueOnce(reply([item(1)]))
      .mockReturnValueOnce(new Promise<Response>((resolve) => (deliver = resolve)));
    await start();
    await waitFor(() => expect(radio).toHaveBeenCalledTimes(2));
    endTrack();
    deliver(reply([item(2)]));
    expect(await screen.findByText("Track 2")).toBeInTheDocument();
  });

  it("retries a failed top-up once the queue has run out", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      radio
        .mockResolvedValueOnce(reply([item(1)]))
        .mockRejectedValueOnce(new Error("offline"))
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValueOnce(reply([item(2)]));
      await start();
      await waitFor(() => expect(radio).toHaveBeenCalledTimes(2));
      endTrack();
      await waitFor(() => expect(radio).toHaveBeenCalledTimes(3));
      await vi.advanceTimersByTimeAsync(5000);
      expect(await screen.findByText("Track 2")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up when nothing it fetches can be played", async () => {
    let next = 0;
    radio.mockImplementation(async () => reply([item(++next)]));
    await start();
    await screen.findByText("Track 1");
    const audio = document.querySelector("audio") as HTMLAudioElement;
    for (let i = 1; i < 10; i += 1) {
      fireEvent.error(audio);
      await screen.findByText(`Track ${i + 1}`);
    }
    fireEvent.error(audio);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText("Track 10")).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Radio stopped" }));
    expect(screen.queryByText("Radio · Hades")).not.toBeInTheDocument();
  });

  it("plays the same track again when the next batch repeats it", async () => {
    radio.mockResolvedValue(reply([item(1)]));
    await start();
    await screen.findByText("Track 1");
    await waitFor(() => expect(radio).toHaveBeenCalledTimes(2));
    vi.mocked(HTMLMediaElement.prototype.play).mockClear();
    endTrack();
    await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalled());
  });

  it("drops a first batch that arrives after something else was chosen", async () => {
    let deliver: (res: Response) => void = () => {};
    radio.mockReturnValueOnce(new Promise<Response>((resolve) => (deliver = resolve)));
    let player: ReturnType<typeof useSoundtrackPlayer> | undefined;
    function Probe() {
      player = useSoundtrackPlayer();
      return null;
    }
    await start(<Probe />);
    await waitFor(() => expect(radio).toHaveBeenCalled());
    act(() => player?.close());
    await act(async () => deliver(reply([item(1)])));
    expect(screen.queryByText("Track 1")).not.toBeInTheDocument();
  });
});
