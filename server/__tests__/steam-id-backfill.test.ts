import { beforeEach, describe, expect, it, vi } from "vitest";

const getAllGames = vi.fn();
const getGame = vi.fn();
const updateGame = vi.fn();
const getSteamAppIdsByGameIds = vi.fn();

vi.mock("../storage.js", () => ({
  storage: {
    getAllGames: () => getAllGames(),
    getGame: (...args: unknown[]) => getGame(...args),
    updateGame: (...args: unknown[]) => updateGame(...args),
  },
}));
vi.mock("../igdb.js", () => ({
  igdbClient: {
    getSteamAppIdsByGameIds: (...args: unknown[]) => getSteamAppIdsByGameIds(...args),
  },
}));
vi.mock("../socket.js", () => ({ notifyUser: vi.fn() }));
vi.mock("../logger.js", () => ({ igdbLogger: { info: vi.fn() } }));

import { backfillSteamAppIds } from "../steam-id-backfill.js";

const game = (id: string, igdbId: number | null, steamAppId: number | null = null) => ({
  id,
  igdbId,
  steamAppId,
  userId: "u",
});

beforeEach(() => vi.resetAllMocks());

describe("backfillSteamAppIds", () => {
  it("fills in the ids IGDB knows, asking once per IGDB game", async () => {
    const games = [game("a", 1), game("b", 1), game("c", 2), game("d", 3, 30), game("e", null)];
    getAllGames.mockResolvedValue(games);
    getGame.mockImplementation(async (id: string) => games.find((g) => g.id === id));
    getSteamAppIdsByGameIds.mockResolvedValue(new Map([[1, 10]]));
    await backfillSteamAppIds();
    expect(getSteamAppIdsByGameIds).toHaveBeenCalledWith([1, 2]);
    expect(updateGame.mock.calls).toEqual([
      ["a", { steamAppId: 10 }],
      ["b", { steamAppId: 10 }],
    ]);
  });

  it("leaves a game that was linked or deleted while IGDB was answering", async () => {
    getAllGames.mockResolvedValue([game("linked", 1), game("gone", 2)]);
    getGame.mockImplementation(async (id: string) =>
      id === "linked" ? game("linked", 1, 99) : undefined
    );
    getSteamAppIdsByGameIds.mockResolvedValue(
      new Map([
        [1, 10],
        [2, 20],
      ])
    );
    await backfillSteamAppIds();
    expect(updateGame).not.toHaveBeenCalled();
  });

  it("does not call IGDB when nothing is missing", async () => {
    getAllGames.mockResolvedValue([game("d", 3, 30)]);
    expect(await backfillSteamAppIds()).toMatchObject({ skipped: true });
    expect(getSteamAppIdsByGameIds).not.toHaveBeenCalled();
  });
});
