import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../ssrf.js", () => ({ safeFetch: fetchMock }));
vi.mock("../storage.js", () => ({ storage: {} }));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const key = (id: number, title: string, published_at?: string) => ({
  game: { id, title, published_at },
});

describe("getItchOwnedGames", () => {
  beforeEach(() => fetchMock.mockReset());

  it("reads pages until an empty one, even after a short page, tolerating an object for empty", async () => {
    fetchMock
      .mockResolvedValueOnce(json({ owned_keys: [key(1, "A", "2019-03-01T00:00:00Z")] }))
      .mockResolvedValueOnce(json({ owned_keys: [key(2, "B"), key(1, "A")] }))
      .mockResolvedValueOnce(json({ owned_keys: {} }));
    const { getItchOwnedGames } = await import("../itch.js");
    const games = await getItchOwnedGames("k");
    expect(games).toEqual([
      { itchGameId: 1, title: "A", year: 2019 },
      { itchGameId: 2, title: "B" },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0]![1].headers.Authorization).toBe("Bearer k");
  });

  it("maps a refused key and keeps the key out of other errors", async () => {
    const { getItchOwnedGames, ItchAuthError, ItchRequestError } = await import("../itch.js");
    fetchMock.mockResolvedValueOnce(json({}, 401));
    await expect(getItchOwnedGames("secret")).rejects.toBeInstanceOf(ItchAuthError);
    fetchMock.mockRejectedValueOnce(new Error("failed https://x?key=secret"));
    const error = await getItchOwnedGames("secret").catch((e: Error) => e);
    expect(error).toBeInstanceOf(ItchRequestError);
    expect((error as Error).message).not.toContain("secret");
  });

  it("keeps reading past a page of rejected entries and rejects an unfinished library", async () => {
    const { getItchOwnedGames, saveItchApiKey, ItchRequestError } = await import("../itch.js");
    fetchMock
      .mockResolvedValueOnce(json({ owned_keys: [{ bad: true }] }))
      .mockResolvedValueOnce(json({ owned_keys: [key(2, "B")] }))
      .mockResolvedValueOnce(json({ owned_keys: [] }));
    expect(await getItchOwnedGames("k")).toEqual([{ itchGameId: 2, title: "B" }]);

    fetchMock.mockImplementation(async () => json({ owned_keys: [key(1, "A")] }));
    await expect(getItchOwnedGames("k")).rejects.toBeInstanceOf(ItchRequestError);

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(new Response("<html>", { status: 200 }));
    await expect(saveItchApiKey("user", "abcdefghijklmnop1234")).rejects.toBeInstanceOf(
      ItchRequestError
    );
  });
});
