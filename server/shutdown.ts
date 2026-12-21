import type { Server } from "node:http";
import type { Duplex } from "node:stream";

export interface ShutdownDeps {
  /** HTTP(S) servers to stop accepting connections on. */
  servers: Server[];
  stopScheduler: () => void;
  /** Lets scheduled tasks that are already running finish (bounded) before anything is closed. */
  drainTasks?: (timeoutMs: number) => Promise<"drained" | "timeout">;
  closeSocketIO: () => Promise<void>;
  closeDatabase: () => Promise<void>;
  exit: (code: number) => void;
  log: (message: string) => void;
  /** Hard deadline so a hung connection can never keep the container waiting for SIGKILL. */
  timeoutMs?: number;
}

/**
 * Budget for a clean stop. A forced exit can take up to one more second to release the
 * database, so the worst case is about 9 s: keep the container's stop grace period above that
 * (Docker's default is 10 s).
 */
export const SHUTDOWN_TIMEOUT_MS = 8000;
/** How long running scheduled tasks (backup, auto-upgrade...) may finish before teardown. */
const TASK_DRAIN_MS = 4000;
const CONNECTION_GRACE_MS = 3000;

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) return resolve();
    server.close(() => resolve());
    // Keep-alive sockets would otherwise hold close() open until they time out.
    server.closeIdleConnections?.();
  });
}

/**
 * Returns an idempotent handler for SIGTERM/SIGINT. As PID 1 in a container Node gets no
 * default signal behaviour, so without this `docker stop` waits for its grace period and
 * ends in SIGKILL, never closing the HTTP servers or the database.
 */
export function createShutdownHandler(deps: ShutdownDeps): (signal: string) => Promise<void> {
  let started = false;
  let exited = false;
  const exitOnce = (code: number): void => {
    if (exited) return;
    exited = true;
    deps.exit(code);
  };

  // Node's closeAllConnections() skips upgraded sockets (WebSockets), so track them here
  // to be able to drop them when the grace period for in-flight work ends.
  const upgraded = new Set<Duplex>();
  let swept = false;
  for (const server of deps.servers) {
    server.on("upgrade", (_req, socket: Duplex) => {
      // Past the grace sweep, anything that still upgrades is dropped immediately.
      if (swept) {
        socket.destroy();
        return;
      }
      upgraded.add(socket);
      socket.once("close", () => upgraded.delete(socket));
    });
  }

  // The database close runs once; the deadline path waits for that same attempt.
  let dbClose: Promise<void> | null = null;
  const closeDatabaseOnce = (): Promise<void> => {
    dbClose ??= Promise.resolve().then(() => deps.closeDatabase());
    return dbClose;
  };

  return async (signal: string) => {
    if (started) return;
    started = true;
    deps.log(`Received ${signal}, shutting down gracefully`);

    let deadlineHit = false;
    const timer = setTimeout(() => {
      deadlineHit = true;
      deps.log("Graceful shutdown timed out, forcing exit");
      // Still release the database (a Postgres pool in particular) before giving up.
      const dbTimer = new Promise((resolve) => setTimeout(resolve, 1000).unref?.());
      void Promise.race([closeDatabaseOnce().catch(() => undefined), dbTimer]).finally(() =>
        exitOnce(1)
      );
    }, deps.timeoutMs ?? SHUTDOWN_TIMEOUT_MS);
    timer.unref?.();

    let grace: NodeJS.Timeout | undefined;
    let code = 0;
    try {
      deps.stopScheduler();
      if (deps.drainTasks) {
        // Best-effort: a failing drain must not skip the rest of the teardown.
        const drained = await deps.drainTasks(TASK_DRAIN_MS).catch((err: unknown) => {
          deps.log(`Task drain failed: ${err instanceof Error ? err.message : String(err)}`);
          return "drained" as const;
        });
        if (drained === "timeout") {
          deps.log("Running tasks did not finish in time, continuing shutdown");
        }
      }
      // After a short grace for in-flight requests, drop whatever is left. Started after the task
      // drain (which keeps the listeners open) but before anything else is awaited, because
      // Socket.IO's close() waits for its listener to drain.
      grace = setTimeout(() => {
        swept = true;
        for (const server of deps.servers) server.closeAllConnections?.();
        for (const socket of upgraded) socket.destroy();
      }, CONNECTION_GRACE_MS);
      grace.unref?.();
      // Idle keep-alive sockets would hold server.close() (also run by Socket.IO) open until the deadline.
      for (const server of deps.servers) server.closeIdleConnections?.();
      // Socket.IO's close() also closes the HTTP server it is attached to and drops its clients.
      await deps.closeSocketIO();
      await Promise.all(deps.servers.map(closeServer));
      await closeDatabaseOnce();
    } catch (err) {
      deps.log(
        `Error during shutdown: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`
      );
      code = 1;
      // An earlier step failed: still try to release the database, but never wait long for it.
      const dbTimer = new Promise((resolve) => setTimeout(resolve, 1000).unref?.());
      await Promise.race([closeDatabaseOnce().catch(() => undefined), dbTimer]);
    }
    clearTimeout(grace);
    // If the deadline already fired, its own exit(1) path owns the status; never report success.
    if (deadlineHit) code = 1;
    clearTimeout(timer);
    exitOnce(code);
  };
}
