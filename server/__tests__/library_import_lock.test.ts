import { describe, it, expect, vi } from "vitest";

vi.mock("../storage.js", () => ({ storage: {} }));
vi.mock("../game-quick-add.js", () => ({ quickAddGameByTitle: vi.fn() }));
vi.mock("../socket.js", () => ({ notifyUser: vi.fn() }));

import { withUserImportLock } from "../library-import.js";

describe("withUserImportLock", () => {
  it("runs imports of one user one after another", async () => {
    const order: string[] = [];
    const slow = withUserImportLock("u1", async () => {
      order.push("a:start");
      await new Promise((r) => setTimeout(r, 20));
      order.push("a:end");
    });
    const fast = withUserImportLock("u1", async () => {
      order.push("b");
    });
    await Promise.all([slow, fast]);
    expect(order).toEqual(["a:start", "a:end", "b"]);
  });

  it("does not make another user wait, and survives a failing import", async () => {
    await expect(
      withUserImportLock("u2", async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    await expect(withUserImportLock("u2", async () => 7)).resolves.toBe(7);
    await expect(withUserImportLock("u3", async () => 1)).resolves.toBe(1);
  });
});
