import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockStorage, notifyUser, retrom, gaseous } = vi.hoisted(() => ({
  mockStorage: { getUserGames: vi.fn(), updateGameStatus: vi.fn(), getAllUsers: vi.fn() },
  notifyUser: vi.fn(),
  retrom: { settings: vi.fn(), listIgdbIds: vi.fn() },
  gaseous: { settings: vi.fn(), listIgdbIds: vi.fn() },
}));

vi.mock("../storage.js", () => ({ storage: mockStorage }));
vi.mock("../socket.js", () => ({ notifyUser }));
vi.mock("../logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock("../retrom.js", () => ({
  readRetromSettings: retrom.settings,
  retromClient: { listIgdbIds: retrom.listIgdbIds },
}));
vi.mock("../gaseous.js", () => ({
  readGaseousSettings: gaseous.settings,
  gaseousClient: { listIgdbIds: gaseous.listIgdbIds },
}));

import { markOwnedFromLibrary, runScheduledOwnershipSync } from "../library-ownership.js";

const game = (id: string, igdbId: number | null, status: string) => ({ id, igdbId, status });

beforeEach(() => {
  vi.clearAllMocks();
  mockStorage.updateGameStatus.mockImplementation(async (id: string) => ({ id }));
});

describe("markOwnedFromLibrary", () => {
  it("promotes only wanted games found in the other library, as a sync", async () => {
    mockStorage.getUserGames.mockResolvedValue([
      game("a", 1, "wanted"),
      game("b", 2, "playing"),
      game("c", 3, "owned"),
      game("d", 4, "downloading"),
      game("e", 5, "wanted"),
      game("f", null, "wanted"),
    ]);
    const result = await markOwnedFromLibrary("u1", "retrom", new Set([1, 2, 3, 4, 99]));
    expect(result).toEqual({ reported: 5, matched: 4, marked: 1 });
    expect(mockStorage.updateGameStatus).toHaveBeenCalledTimes(1);
    expect(mockStorage.updateGameStatus).toHaveBeenCalledWith(
      "a",
      { status: "owned" },
      { syncSource: "retrom", allowWanted: true }
    );
    expect(notifyUser).toHaveBeenCalledWith("gameUpdated", "a", "u1");
  });

  it("does not count a game the user changed by hand in the meantime", async () => {
    mockStorage.getUserGames.mockResolvedValue([game("a", 1, "wanted")]);
    mockStorage.updateGameStatus.mockResolvedValue(undefined);
    const result = await markOwnedFromLibrary("u1", "gaseous", new Set([1]));
    expect(result.marked).toBe(0);
    expect(notifyUser).not.toHaveBeenCalled();
  });
});

describe("runScheduledOwnershipSync", () => {
  const on = { enabled: true, syncOwned: true, url: "http://x", password: "pw" };

  beforeEach(() => {
    mockStorage.getAllUsers.mockResolvedValue([{ id: "u1" }, { id: "u2" }]);
    mockStorage.getUserGames.mockResolvedValue([game("a", 1, "wanted")]);
    retrom.settings.mockResolvedValue({ ...on, syncOwned: false });
    gaseous.settings.mockResolvedValue({ ...on, syncOwned: false });
  });

  it("does nothing while both syncs are off", async () => {
    await runScheduledOwnershipSync();
    expect(mockStorage.getAllUsers).not.toHaveBeenCalled();
  });

  it("syncs every user from each source that is on, and one failing does not stop the other", async () => {
    retrom.settings.mockResolvedValue(on);
    gaseous.settings.mockResolvedValue(on);
    retrom.listIgdbIds.mockRejectedValue(new Error("down"));
    gaseous.listIgdbIds.mockResolvedValue(new Set([1]));
    await runScheduledOwnershipSync();
    expect(mockStorage.updateGameStatus).toHaveBeenCalledTimes(2);
    expect(mockStorage.updateGameStatus).toHaveBeenCalledWith(
      "a",
      { status: "owned" },
      { syncSource: "gaseous", allowWanted: true }
    );
  });
});
