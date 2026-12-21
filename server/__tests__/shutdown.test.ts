import { createServer } from "node:http";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { createShutdownHandler } from "../shutdown.js";

function makeDeps() {
  const order: string[] = [];
  const server = createServer();
  const deps = {
    servers: [server],
    stopScheduler: vi.fn(() => void order.push("scheduler")),
    closeSocketIO: vi.fn(async () => void order.push("socket")),
    closeDatabase: vi.fn(async () => void order.push("db")),
    exit: vi.fn(),
    log: vi.fn(),
  };
  return { deps, order, server };
}

describe("createShutdownHandler", () => {
  it("stops the scheduler, sockets, servers and database, then exits 0", async () => {
    const { deps, order, server } = makeDeps();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    await createShutdownHandler(deps)("SIGTERM");
    expect(server.listening).toBe(false);
    expect(order).toEqual(["scheduler", "socket", "db"]);
    expect(deps.exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it("runs only once when signalled twice", async () => {
    const { deps } = makeDeps();
    const handler = createShutdownHandler(deps);
    await Promise.all([handler("SIGTERM"), handler("SIGINT")]);
    expect(deps.closeDatabase).toHaveBeenCalledTimes(1);
    expect(deps.exit).toHaveBeenCalledTimes(1);
  });

  it("exits 1 when a step fails", async () => {
    const { deps } = makeDeps();
    deps.closeDatabase.mockRejectedValue(new Error("boom"));
    await createShutdownHandler(deps)("SIGTERM");
    expect(deps.exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("forces exit when shutdown hangs", async () => {
    vi.useFakeTimers();
    try {
      const { deps } = makeDeps();
      deps.closeDatabase.mockReturnValue(new Promise(() => {}));
      void createShutdownHandler({ ...deps, timeoutMs: 50 })("SIGTERM");
      await vi.advanceTimersByTimeAsync(1100);
      expect(deps.exit).toHaveBeenCalledWith(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it("still exits 1 when the database closes after the deadline fired", async () => {
    vi.useFakeTimers();
    try {
      const { deps } = makeDeps();
      deps.closeDatabase.mockReturnValue(new Promise<void>((r) => setTimeout(r, 500)));
      void createShutdownHandler({ ...deps, timeoutMs: 50 })("SIGTERM");
      await vi.advanceTimersByTimeAsync(1100);
      expect(deps.exit).toHaveBeenCalledTimes(1);
      expect(deps.exit).toHaveBeenCalledWith(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("destroys upgraded sockets after the grace period, including late ones", async () => {
    vi.useFakeTimers();
    try {
      const { deps, server } = makeDeps();
      deps.closeSocketIO.mockReturnValue(new Promise(() => {}));
      void createShutdownHandler({ ...deps, timeoutMs: 20000 })("SIGTERM");
      const early = new PassThrough();
      const late = new PassThrough();
      server.emit("upgrade", {}, early);
      await vi.advanceTimersByTimeAsync(3100);
      expect(early.destroyed).toBe(true);
      server.emit("upgrade", {}, late);
      expect(late.destroyed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
  it("lets running tasks drain before closing anything, and continues on timeout", async () => {
    const { deps, order } = makeDeps();
    const drainTasks = vi.fn(async () => {
      order.push("drain");
      return "timeout" as const;
    });
    await createShutdownHandler({ ...deps, drainTasks })("SIGTERM");
    expect(order).toEqual(["scheduler", "drain", "socket", "db"]);
    expect(deps.exit).toHaveBeenCalledExactlyOnceWith(0);
  });
  it("keeps tearing down when the task drain rejects", async () => {
    const { deps, order } = makeDeps();
    const drainTasks = vi.fn().mockRejectedValue(new Error("drain boom"));
    await createShutdownHandler({ ...deps, drainTasks })("SIGTERM");
    expect(order).toEqual(["scheduler", "socket", "db"]);
    expect(deps.exit).toHaveBeenCalledExactlyOnceWith(0);
  });
  it("still closes the database when an earlier step fails", async () => {
    const { deps, order } = makeDeps();
    deps.closeSocketIO.mockRejectedValue(new Error("socket boom"));
    await createShutdownHandler(deps)("SIGTERM");
    expect(order).toEqual(["scheduler", "db"]);
    expect(deps.exit).toHaveBeenCalledExactlyOnceWith(1);
  });
});
