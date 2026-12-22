// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi, describe, it, expect, beforeEach } from "vitest";
import * as queryClientLib from "@/lib/queryClient";
import { SoundtrackPlayerProvider, soundtrackStreamUrl } from "@/lib/soundtrack-player";
import { apiErrorMessage } from "@/lib/api-error";
import { MusicServerSettings } from "@/components/MusicServerSettings";
import ServerSoundtrack, { type ServerSoundtrackData } from "@/components/ServerSoundtrack";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

const saved = { provider: "subsonic", url: "http://navi:4533", username: "u", secret: "********" };
const reply = (body: unknown) => ({ json: async () => body }) as Response;

function wrap(children: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, queryFn: async () => saved } },
  });
  return render(
    <QueryClientProvider client={client}>
      <SoundtrackPlayerProvider>{children}</SoundtrackPlayerProvider>
    </QueryClientProvider>
  );
}

const api = vi.spyOn(queryClientLib, "apiRequest");

beforeEach(() => {
  toast.mockClear();
  api.mockReset();
});

describe("music server settings", () => {
  it("shows the saved server and saves or tests what is on screen", async () => {
    api.mockResolvedValue(reply({ success: true }));
    wrap(<MusicServerSettings />);
    await waitFor(() => expect(screen.getByLabelText("Server URL")).toHaveValue(saved.url));
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "new" } });
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith("POST", "/api/settings/music-server/test", {
        ...saved,
        secret: "new",
      })
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({ title: "Music server settings saved" })
    );
  });

  it("does not allow saving before the saved settings are read", () => {
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { queryFn: () => new Promise(() => {}) } },
          })
        }
      >
        <MusicServerSettings />
      </QueryClientProvider>
    );
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("shows the server's reason when a test fails", async () => {
    api.mockRejectedValue(new Error('502: {"error":"Wrong password"}'));
    wrap(<MusicServerSettings />);
    await waitFor(() => expect(screen.getByLabelText("Server URL")).toHaveValue(saved.url));
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: "Wrong password" }))
    );
  });
});

describe("soundtrack from the music server", () => {
  const data: ServerSoundtrackData = { configured: true, album: null, tracks: [] };

  it("lets the user pick an album when none matched", async () => {
    const album = { id: "al-1", name: "Hades OST", artist: "D", trackCount: 2 };
    api.mockImplementation(async (method) =>
      reply(method === "GET" ? { server: "s1", albums: [album] } : { success: true })
    );
    wrap(<ServerSoundtrack gameId="g1" gameTitle="Hades" data={data} />);
    expect(screen.getByText(/No album on your music server/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Choose album" }));
    fireEvent.change(screen.getByLabelText("Search albums"), { target: { value: "hades ost" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click(await screen.findByRole("button", { name: /Hades OST/ }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith("PUT", "/api/games/g1/music/album", {
        album,
        server: "s1",
      })
    );
  });

  it("lists the matched album's tracks", () => {
    wrap(
      <ServerSoundtrack
        gameId="g1"
        gameTitle="Hades"
        data={{
          configured: true,
          album: { id: "al-1", name: "Hades OST", artist: "D", trackCount: 1 },
          tracks: [{ id: "t1", title: "No Escape", folder: "", format: "mp3", size: 0 }],
        }}
      />
    );
    expect(screen.getByText("From your music server: Hades OST")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Play No Escape" })).toBeInTheDocument();
  });

  it("streams server tracks from the music route", () => {
    expect(soundtrackStreamUrl("g", "t", "server", "s1")).toBe(
      "/api/games/g/music/tracks/t/stream?server=s1"
    );
    expect(apiErrorMessage(new Error("500: boom"))).toBe("boom");
  });
});
