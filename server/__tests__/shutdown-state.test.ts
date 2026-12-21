import { afterEach, describe, expect, it } from "vitest";
import { isShuttingDown, markShuttingDown, resetShuttingDown } from "../shutdown-state.js";

describe("shutdown-state", () => {
  afterEach(() => resetShuttingDown());

  it("flips on markShuttingDown and clears on reset", () => {
    expect(isShuttingDown()).toBe(false);
    markShuttingDown();
    expect(isShuttingDown()).toBe(true);
    resetShuttingDown();
    expect(isShuttingDown()).toBe(false);
  });
});
