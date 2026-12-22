// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import * as queryClientLib from "@/lib/queryClient";
import { SoundtrackPlayerProvider, useSoundtrackPlayer } from "@/lib/soundtrack-player";
import SoundtrackMiniPlayer from "@/components/SoundtrackMiniPlayer";
import GameSoundtrack from "@/components/GameSoundtrack";

const tracks = [
  { id: "a", title: "Main Theme", folder: "OST", format: "mp3", size: 1 },
  { id: "b", title: "Tavern Song", folder: "OST", format: "flac", size: 1 },
];

function Harness() {
  return (
    <SoundtrackPlayerProvider>
      <GameSoundtrack gameId="g1" gameTitle="Quest" coverUrl={null} tracks={tracks} />
      <SoundtrackMiniPlayer />
    </SoundtrackPlayerProvider>
  );
}

function VolumeProbe() {
  const { volume, setVolume } = useSoundtrackPlayer();
  return (
    <button onClick={() => setVolume(0)} data-testid="vol">
      {volume}
    </button>
  );
}

describe("soundtrack player", () => {
  beforeEach(() => {
    localStorage.clear();
    // jsdom does not implement playback, so track the paused state ourselves.
    const state = new WeakMap<HTMLMediaElement, boolean>();
    vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(function (
      this: HTMLMediaElement
    ) {
      return state.get(this) ?? true;
    });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
      this: HTMLMediaElement
    ) {
      state.set(this, false);
      this.dispatchEvent(new Event("play"));
      return Promise.resolve();
    });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
      this: HTMLMediaElement
    ) {
      state.set(this, true);
      this.dispatchEvent(new Event("pause"));
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("shows no player until something is played", () => {
    render(<Harness />);
    expect(screen.queryByLabelText("Soundtrack player")).toBeNull();
    expect(screen.getByText("2 tracks found in the game folder")).toBeInTheDocument();
  });

  it("plays a track, moves through the queue and closes", () => {
    render(<Harness />);
    fireEvent.click(screen.getByLabelText("Play Main Theme"));
    const player = screen.getByLabelText("Soundtrack player");
    expect(player).toHaveTextContent("Main Theme");
    expect(player.closest("body")?.querySelector("audio")?.getAttribute("src")).toContain(
      "/api/games/g1/soundtrack/tracks/a/stream"
    );

    fireEvent.click(screen.getByLabelText("Next track"));
    expect(screen.getByLabelText("Soundtrack player")).toHaveTextContent("Tavern Song");
    expect(screen.getByLabelText("Next track")).toBeDisabled();

    fireEvent.click(screen.getByLabelText("Previous track"));
    expect(screen.getByLabelText("Soundtrack player")).toHaveTextContent("Main Theme");

    fireEvent.click(screen.getByLabelText("Close player"));
    expect(screen.queryByLabelText("Soundtrack player")).toBeNull();
  });

  it("pauses and resumes from the mini-player", () => {
    render(<Harness />);
    fireEvent.click(screen.getByText("Play all"));
    expect(screen.getByLabelText("Pause")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Pause"));
    expect(screen.getByLabelText("Play")).toBeInTheDocument();
  });

  it("advances to the next track when one ends", () => {
    render(<Harness />);
    fireEvent.click(screen.getByText("Play all"));
    const audio = document.querySelector("audio") as HTMLAudioElement;
    act(() => {
      audio.dispatchEvent(new Event("ended"));
    });
    expect(screen.getByLabelText("Soundtrack player")).toHaveTextContent("Tavern Song");
  });

  it("restarts the current track when Play all is pressed again", () => {
    render(<Harness />);
    fireEvent.click(screen.getByText("Play all"));
    const play = HTMLMediaElement.prototype.play as unknown as ReturnType<typeof vi.fn>;
    const before = play.mock.calls.length;
    fireEvent.click(screen.getByText("Play all"));
    expect(play.mock.calls.length).toBeGreaterThan(before);
  });

  it("lets the user unmute from the mini-player", () => {
    localStorage.setItem("questarr:soundtrack-volume", "0");
    render(<Harness />);
    fireEvent.click(screen.getByText("Play all"));
    fireEvent.click(screen.getByLabelText("Unmute"));
    expect(localStorage.getItem("questarr:soundtrack-volume")).toBe("0.8");
    expect(screen.getByLabelText("Mute")).toBeInTheDocument();
  });

  it("plays through an authenticated fetch for a bearer-only session", async () => {
    queryClientLib.setBearerToken("tok");
    const createObjectURL = vi.fn(() => "blob:track");
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue({ ok: true, blob: async () => new Blob(["x"]) } as Response);
    try {
      render(<Harness />);
      fireEvent.click(screen.getByLabelText("Play Main Theme"));
      await waitFor(() => expect(createObjectURL).toHaveBeenCalled());
      expect(document.querySelector("audio")?.getAttribute("src")).toBe("blob:track");
      const init = fetchSpy.mock.calls[0]?.[1] as RequestInit;
      expect(new Headers(init.headers).get("Authorization")).toBe("Bearer tok");
    } finally {
      queryClientLib.setBearerToken(null);
    }
  });

  it("restores a muted volume from storage", () => {
    localStorage.setItem("questarr:soundtrack-volume", "0");
    render(
      <SoundtrackPlayerProvider>
        <VolumeProbe />
      </SoundtrackPlayerProvider>
    );
    expect(screen.getByTestId("vol")).toHaveTextContent("0");
  });

  it("falls back to the default volume and persists changes", () => {
    render(
      <SoundtrackPlayerProvider>
        <VolumeProbe />
      </SoundtrackPlayerProvider>
    );
    expect(screen.getByTestId("vol")).toHaveTextContent("0.8");
    fireEvent.click(screen.getByTestId("vol"));
    expect(localStorage.getItem("questarr:soundtrack-volume")).toBe("0");
  });
});
