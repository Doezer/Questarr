import { beforeEach, describe, expect, it, vi } from "vitest";

const getAllGames = vi.fn();
const linkSteamAppId = vi.fn();
const getSteamAppIdsByGameIds = vi.fn();

vi.mock("../storage.js", () => ({
  storage: {
    getAllGames: () => getAllGames(),
    linkSteamAppId: (...args: unknown[]) => linkSteamAppId(...args),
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
import { notifyUser } from "../socket.js";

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
    getSteamAppIdsByGameIds.mockResolvedValue(new Map([[1, 10]]));
    await backfillSteamAppIds();
    expect(getSteamAppIdsByGameIds).toHaveBeenCalledWith([1, 2]);
    expect(linkSteamAppId.mock.calls).toEqual([
      ["a", 1, 10],
      ["b", 1, 10],
    ]);
  });

  it("announces only the games the conditional write linked", async () => {
    getAllGames.mockResolvedValue([game("linked", 1), game("free", 2)]);
    linkSteamAppId.mockImplementation(async (id: string) =>
      id === "free" ? game("free", 2, 20) : undefined
    );
    getSteamAppIdsByGameIds.mockResolvedValue(
      new Map([
        [1, 10],
        [2, 20],
      ])
    );
    await backfillSteamAppIds();
    expect(vi.mocked(notifyUser).mock.calls).toEqual([["gameUpdated", "free", "u"]]);
  });

  it("does not call IGDB when nothing is missing", async () => {
    getAllGames.mockResolvedValue([game("d", 3, 30)]);
    expect(await backfillSteamAppIds()).toMatchObject({ skipped: true });
    expect(getSteamAppIdsByGameIds).not.toHaveBeenCalled();
  });
});
