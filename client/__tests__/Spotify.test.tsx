// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import * as queryClientLib from "@/lib/queryClient";
import { SoundtrackPlayerProvider } from "@/lib/soundtrack-player";
import { SpotifyPlayerProvider, useSpotifyPlayer } from "@/lib/spotify-player";
import { SpotifySettings } from "@/components/SpotifySettings";
import SpotifySoundtrack, { type SpotifySoundtrackData } from "@/components/SpotifySoundtrack";
import SpotifyMiniPlayer from "@/components/SpotifyMiniPlayer";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

const reply = (body: unknown) => ({ json: async () => body }) as Response;
const api = vi.spyOn(queryClientLib, "apiRequest");

function wrap(children: React.ReactNode, status = { connected: false, clientId: "" }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, queryFn: async () => status } },
  });
  return render(
    <QueryClientProvider client={client}>
      <SoundtrackPlayerProvider>
        <SpotifyPlayerProvider>
          {children}
          <SpotifyMiniPlayer />
        </SpotifyPlayerProvider>
      </SoundtrackPlayerProvider>
    </QueryClientProvider>
  );
}

const listeners = new Map<string, (data: unknown) => void>();
const sdkPlayer = {
  connect: vi.fn(async () => {
    listeners.get("ready")?.({ device_id: "dev" });
    return true;
  }),
  disconnect: vi.fn(),
  pause: vi.fn(),
  togglePlay: vi.fn(),
  previousTrack: vi.fn(),
  nextTrack: vi.fn(),
  addListener: (event: string, callback: (data: never) => void) => {
    listeners.set(event, callback as (data: unknown) => void);
  },
};

beforeEach(() => {
  toast.mockClear();
  api.mockReset();
  listeners.clear();
  window.Spotify = {
    Player: vi.fn(function () {
      return sdkPlayer;
    }) as never,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true }))
  );
});
afterEach(() => {
  delete window.Spotify;
  vi.unstubAllGlobals();
});

describe("Spotify settings", () => {
  it("states the requirements and refuses a plain http address", async () => {
    wrap(<SpotifySettings />);
    await screen.findByLabelText("Client ID");
    expect(screen.getByText("Spotify Premium")).toBeInTheDocument();
    expect(screen.getByText("your own Spotify developer app")).toBeInTheDocument();
    expect(screen.getByText("five users")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("HTTPS");
    fireEvent.change(screen.getByLabelText("Client ID"), { target: { value: "abc" } });
    expect(screen.getByRole("button", { name: "Connect Spotify" })).toBeDisabled();
  });

  it("offers a retry rather than the sign-in form when the status fails", async () => {
    const client = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          queryFn: async () => {
            throw new Error("down");
          },
        },
      },
    });
    render(
      <QueryClientProvider client={client}>
        <SpotifySettings />
      </QueryClientProvider>
    );
    expect(await screen.findByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Client ID")).not.toBeInTheDocument();
  });

  it("disconnects", async () => {
    api.mockResolvedValue(reply({ success: true }));
    wrap(<SpotifySettings />, { connected: true, clientId: "abc" });
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("DELETE", "/api/spotify"));
  });
});

const data: SpotifySoundtrackData = {
  connected: true,
  album: { id: "al1", name: "Hades OST", artist: "D", trackCount: 1, image: null },
  tracks: [{ id: "tr1", title: "No Escape", artist: "D", disc: 1, durationMs: 61_000 }],
};

describe("Spotify playback", () => {
  it("plays through the in-browser device and shows what is playing", async () => {
    api.mockResolvedValue(reply({ accessToken: "tok" }));
    wrap(<SpotifySoundtrack gameId="g1" gameTitle="Hades" data={data} />);
    expect(screen.getByRole("link", { name: "From Spotify" })).toHaveAttribute(
      "href",
      "https://open.spotify.com/album/al1"
    );
    expect(screen.getByText("1:01")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Play No Escape" }));
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        "https://api.spotify.com/v1/me/player/play?device_id=dev",
        expect.objectContaining({
          body: JSON.stringify({ uris: ["spotify:track:tr1"], offset: { position: 0 } }),
        })
      )
    );
    act(() =>
      listeners.get("player_state_changed")?.({
        paused: false,
        track_window: {
          current_track: {
            id: "tr1",
            name: "No Escape",
            artists: [{ name: "D" }],
            album: { name: "Hades OST", uri: "spotify:album:al1", images: [] },
          },
        },
      })
    );
    fireEvent.click(screen.getByRole("button", { name: "Pause Spotify" }));
    expect(sdkPlayer.togglePlay).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close Spotify player" }));
    expect(sdkPlayer.disconnect).toHaveBeenCalled();
  });

  it("reports an account without Premium", async () => {
    sdkPlayer.connect.mockImplementationOnce(async () => {
      listeners.get("account_error")?.({ message: "x" });
      return true;
    });
    wrap(<SpotifySoundtrack gameId="g1" gameTitle="Hades" data={data} />);
    fireEvent.click(screen.getByRole("button", { name: "Play on Spotify" }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ description: "Playback needs Spotify Premium" })
      )
    );
  });

  it("gives up when no token can be had, and can be tried again", async () => {
    api.mockRejectedValueOnce(new Error("no token")).mockResolvedValue(reply({ accessToken: "t" }));
    sdkPlayer.connect.mockImplementationOnce(async () => {
      (
        window.Spotify!.Player as unknown as ReturnType<typeof vi.fn>
      ).mock.calls[0]![0].getOAuthToken(() => {});
      return true;
    });
    wrap(<SpotifySoundtrack gameId="g1" gameTitle="Hades" data={data} />);
    fireEvent.click(screen.getByRole("button", { name: "Play on Spotify" }));
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Play on Spotify" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  });

  it("does not start playback once the player was closed", async () => {
    let answer: (value: Response) => void = () => {};
    api.mockImplementation(() => new Promise<Response>((resolve) => (answer = resolve)));
    const Closer = () => {
      const { close } = useSpotifyPlayer();
      return <button onClick={close}>stop</button>;
    };
    wrap(
      <>
        <Closer />
        <SpotifySoundtrack gameId="g1" gameTitle="Hades" data={data} />
      </>
    );
    fireEvent.click(screen.getByRole("button", { name: "Play on Spotify" }));
    await waitFor(() => expect(api).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "stop" }));
    await act(async () => answer(reply({ accessToken: "late" })));
    expect(fetch).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it("says Spotify did not answer when a playback request times out", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.mockResolvedValue(reply({ accessToken: "tok" }));
    vi.mocked(fetch).mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) =>
          init!.signal!.addEventListener("abort", () => reject(new DOMException("aborted")))
        )
    );
    wrap(<SpotifySoundtrack gameId="g1" gameTitle="Hades" data={data} />);
    fireEvent.click(screen.getByRole("button", { name: "Play on Spotify" }));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ description: "Spotify did not answer" })
    );
    vi.useRealTimers();
  });

  it("gives the token request the same deadline", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.mockImplementation(
      (_method, _url, _data, signal) =>
        new Promise((_resolve, reject) =>
          signal!.addEventListener("abort", () => reject(new DOMException("aborted")))
        )
    );
    wrap(<SpotifySoundtrack gameId="g1" gameTitle="Hades" data={data} />);
    fireEvent.click(screen.getByRole("button", { name: "Play on Spotify" }));
    await waitFor(() => expect(api).toHaveBeenCalled());
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ description: "Spotify did not answer" })
    );
    expect(fetch).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("waits for Spotify's script before the play buttons work", async () => {
    const Player = window.Spotify!.Player;
    delete window.Spotify;
    wrap(<SpotifySoundtrack gameId="g1" gameTitle="Hades" data={data} />);
    const all = screen.getByRole("button", { name: "Play on Spotify" });
    expect(all).toBeDisabled();
    expect(screen.getByRole("button", { name: "Play No Escape" })).toBeDisabled();
    act(() => {
      window.Spotify = { Player };
      window.onSpotifyWebPlaybackSDKReady?.();
    });
    await waitFor(() => expect(all).toBeEnabled());
  });

  it("asks for another click when the script only loads on the first one", async () => {
    const Player = window.Spotify!.Player;
    delete window.Spotify;
    const append = vi.spyOn(document.body, "appendChild");
    try {
      wrap(<SpotifySoundtrack gameId="g1" gameTitle="Hades" data={data} />);
      const all = screen.getByRole("button", { name: "Play on Spotify" });
      // The load made ahead of the click fails.
      const script = append.mock.calls
        .map(([node]) => node)
        .find((node) => node instanceof HTMLScriptElement) as HTMLScriptElement;
      act(() => void script.onerror?.(new Event("error")));
      await waitFor(() => expect(all).toBeEnabled());
      const loads = append.mock.calls.length;
      fireEvent.click(all);
      expect(append.mock.calls.length).toBeGreaterThan(loads);
      act(() => {
        window.Spotify = { Player };
        window.onSpotifyWebPlaybackSDKReady?.();
      });
      await waitFor(() =>
        expect(toast).toHaveBeenCalledWith(
          expect.objectContaining({ description: "Press play again." })
        )
      );
      expect(Player).not.toHaveBeenCalled();
    } finally {
      append.mockRestore();
    }
  });

  it("reports an error Spotify sends after the device is ready", async () => {
    api.mockResolvedValue(reply({ accessToken: "tok" }));
    wrap(<SpotifySoundtrack gameId="g1" gameTitle="Hades" data={data} />);
    fireEvent.click(screen.getByRole("button", { name: "Play on Spotify" }));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    act(() => listeners.get("authentication_error")?.({ message: "Signed out" }));
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: "Signed out" }));
  });

  it("lets the user pick another album", async () => {
    const other = { id: "al2", name: "Other", artist: "D", trackCount: 3, image: null };
    api.mockImplementation(async (method) =>
      reply(method === "GET" ? { albums: [other] } : { success: true })
    );
    wrap(<SpotifySoundtrack gameId="g1" gameTitle="Hades" data={data} />);
    fireEvent.click(screen.getByRole("button", { name: "Choose Spotify album" }));
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click(await screen.findByRole("button", { name: /Other/ }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith("PUT", "/api/games/g1/spotify/album", { album: other })
    );
  });
});
