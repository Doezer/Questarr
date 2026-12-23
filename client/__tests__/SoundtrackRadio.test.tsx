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

  const endTrack = () => fireEvent.ended(document.querySelector("audio") as HTMLAudioElement);

  it("plays a batch that arrives after the last track ended", async () => {
    let deliver: (res: Response) => void = () => {};
    api
      .mockResolvedValueOnce(reply([item(1)]))
      .mockReturnValueOnce(new Promise<Response>((resolve) => (deliver = resolve)));
    start();
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
    endTrack();
    deliver(reply([item(2)]));
    expect(await screen.findByText("Track 2")).toBeInTheDocument();
  });

  it("retries a failed top-up once the queue has run out", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api
        .mockResolvedValueOnce(reply([item(1)]))
        .mockRejectedValueOnce(new Error("offline"))
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValueOnce(reply([item(2)]));
      start();
      await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
      endTrack();
      await waitFor(() => expect(api).toHaveBeenCalledTimes(3));
      await vi.advanceTimersByTimeAsync(5000);
      expect(await screen.findByText("Track 2")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up when nothing it fetches can be played", async () => {
    let next = 0;
    api.mockImplementation(async () => reply([item(++next)]));
    start();
    await screen.findByText("Track 1");
    const audio = document.querySelector("audio") as HTMLAudioElement;
    for (let i = 1; i < 10; i += 1) {
      fireEvent.error(audio);
      await screen.findByText(`Track ${i + 1}`);
    }
    fireEvent.error(audio);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText("Track 10")).toBeInTheDocument();
  });
});
