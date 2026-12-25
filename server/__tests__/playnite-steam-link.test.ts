import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Game } from "../../shared/schema.js";

const linkSteamAppId = vi.fn();
vi.mock("../storage.js", () => ({ storage: { linkSteamAppId } }));
vi.mock("../socket.js", () => ({ notifyUser: vi.fn() }));
vi.mock("../logger.js", () => ({ routesLogger: { warn: vi.fn() } }));

const { createSteamAppIdLinker } = await import("../playnite-steam-link.js");

const game = (id: string, title: string) => ({ id, title, igdbId: null, steamAppId: null }) as Game;

describe("createSteamAppIdLinker", () => {
  beforeEach(() => {
    linkSteamAppId.mockReset().mockResolvedValue({});
  });

  it("does not give an id it just stored to a second game", async () => {
    const [first, second] = [game("g1", "One"), game("g2", "Two")];
    const linker = createSteamAppIdLinker([first, second], "user-1");

    expect(await linker.link(first, 5)).toBe(true);
    expect(await linker.link(second, 5)).toBe(false);

    expect(linkSteamAppId.mock.calls).toEqual([["g1", null, 5, { unclaimedOnly: true }]]);
  });
});
