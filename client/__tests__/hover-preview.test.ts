/** @vitest-environment jsdom */
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import * as queryClientLib from "@/lib/queryClient";
import {
  setAudioBusy,
  setHoverPreviewAllowed,
  startHoverPreview,
  stopHoverPreview,
} from "@/lib/hover-preview";

const game = { id: "g1", libraryPath: "/games/hades" };
const track = (id: string, folder: string) => ({
  id,
  folder,
  title: id,
  format: "mp3",
  size: 1,
});
const api = vi.spyOn(queryClientLib, "apiRequest");
const played: string[] = [];
const pause = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  api.mockReset();
  api.mockResolvedValue({
    json: async () => ({ tracks: [track("voice", "data"), track("theme", "OST")] }),
  } as unknown as Response);
  played.length = 0;
  pause.mockReset();
  vi.stubGlobal(
    "Audio",
    class {
      volume = 1;
      pause = pause;
      constructor(private src: string) {}
      async play() {
        played.push(this.src);
      }
    }
  );
  setHoverPreviewAllowed(true);
});
afterEach(() => {
  stopHoverPreview();
  setHoverPreviewAllowed(false);
  setAudioBusy("local", false);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("hover preview", () => {
  it("plays the soundtrack after a moment and stops when the pointer leaves", async () => {
    startHoverPreview(game);
    expect(api).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(800);
    expect(played).toHaveLength(1);
    expect(played[0]).toContain("/soundtrack/tracks/theme/stream");

    stopHoverPreview(game.id);
    expect(pause).toHaveBeenCalled();
  });

  it("does nothing when the pointer only passes over", async () => {
    startHoverPreview(game);
    stopHoverPreview(game.id);
    await vi.advanceTimersByTimeAsync(2000);
    expect(api).not.toHaveBeenCalled();
  });

  it("stays quiet when switched off or while a player is playing", async () => {
    setHoverPreviewAllowed(false);
    startHoverPreview(game);
    setHoverPreviewAllowed(true);
    setAudioBusy("local", true);
    startHoverPreview(game);
    await vi.advanceTimersByTimeAsync(2000);
    expect(api).not.toHaveBeenCalled();
  });
});
