import { beforeEach, describe, expect, it, vi } from "vitest";

const { scansMock } = vi.hoisted(() => ({ scansMock: vi.fn() }));
vi.mock("../library-targets.js", () => ({ requestLibraryTargetScans: scansMock }));
vi.mock("../downloaders.js", () => ({ DownloaderManager: {} }));
vi.mock("fs-extra", () => ({ default: {} }));

import { ImportManager } from "../services/ImportManager.js";

type Notify = (
  download: { downloadTitle?: string | null; category?: string | null },
  game: { title: string },
  libraryPath: string,
  addon: boolean
) => Promise<void>;

function notifier(): Notify {
  const manager = Object.create(ImportManager.prototype) as Record<string, unknown>;
  return (manager["notifyLibraryTargets"] as Notify).bind(manager);
}

describe("telling the library targets about an import", () => {
  beforeEach(() => scansMock.mockReset());

  it("hands over the release's own details", async () => {
    await notifier()(
      { downloadTitle: "Cool.Game.v1.5-GRP" },
      { title: "Cool Game" },
      "/lib/Cool",
      false
    );
    expect(scansMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Cool Game", libraryPath: "/lib/Cool", version: "v1.5" })
    );
  });

  it("sends no game details for an add-on, which lands outside the game's entry", async () => {
    await notifier()(
      { downloadTitle: "Cool.Game.Update.v1.6-GRP" },
      { title: "Cool Game" },
      "/lib/Cool",
      true
    );
    expect(scansMock).toHaveBeenCalledTimes(1);
    expect(scansMock.mock.calls[0]).toEqual([]);
  });

  it("sends no game details for an update filed in the game's own folder", async () => {
    await notifier()(
      { downloadTitle: "Cool.Game.Update.v1.6-GRP", category: "update" },
      { title: "Cool Game" },
      "/lib/Cool",
      false
    );
    expect(scansMock.mock.calls[0]).toEqual([]);
  });
});
