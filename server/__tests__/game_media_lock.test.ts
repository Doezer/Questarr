import { describe, expect, it } from "vitest";
import { withGameMediaLock } from "../game-media-lock.js";

describe("withGameMediaLock", () => {
  it("runs tasks for the same game one after another, even when one fails", async () => {
    const order: string[] = [];
    const first = withGameMediaLock("g1", async () => {
      order.push("first:start");
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push("first:end");
      throw new Error("boom");
    });
    const second = withGameMediaLock("g1", async () => {
      order.push("second");
      return 2;
    });
    await expect(first).rejects.toThrow("boom");
    await expect(second).resolves.toBe(2);
    expect(order).toEqual(["first:start", "first:end", "second"]);
  });

  it("does not make different games wait for each other", async () => {
    const order: string[] = [];
    const slow = withGameMediaLock("a", async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      order.push("a");
    });
    const fast = withGameMediaLock("b", async () => {
      order.push("b");
    });
    await Promise.all([slow, fast]);
    expect(order).toEqual(["b", "a"]);
  });
});
