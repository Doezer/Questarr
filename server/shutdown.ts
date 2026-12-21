import type { Server } from "node:http";

export interface ShutdownDeps {
  /** HTTP(S) servers to stop accepting connections on. */
  servers: Server[];
  stopScheduler: () => void;
  closeSocketIO: () => Promise<void>;
  closeDatabase: () => Promise<void>;
  exit: (code: number) => void;
  log: (message: string) => void;
  /** Hard deadline so a hung connection can never keep the container waiting for SIGKILL. */
  timeoutMs?: number;
}

export const SHUTDOWN_TIMEOUT_MS = 8000;
const CONNECTION_GRACE_MS = 3000;

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) return resolve();
    const grace = setTimeout(() => server.closeAllConnections?.(), CONNECTION_GRACE_MS);
    grace.unref?.();
    server.close(() => {
      clearTimeout(grace);
      resolve();
    });
    // Keep-alive sockets would otherwise hold close() open until they time out.
    server.closeIdleConnections?.();
    // After a short grace for in-flight requests, drop whatever is left (e.g. a second
    // listener's Socket.IO transport that io.close() does not own).
  });
}

/**
 * Returns an idempotent handler for SIGTERM/SIGINT. As PID 1 in a container Node gets no
 * default signal behaviour, so without this `docker stop` waits for its grace period and
 * ends in SIGKILL, never closing the HTTP servers or the database.
 */
export function createShutdownHandler(deps: ShutdownDeps): (signal: string) => Promise<void> {
  let started = false;
  return async (signal: string) => {
    if (started) return;
    started = true;
    deps.log(`Received ${signal}, shutting down gracefully`);

    const timer = setTimeout(() => {
      deps.log("Graceful shutdown timed out, forcing exit");
      // Still release the database (a Postgres pool in particular) before giving up.
      const dbTimer = new Promise((resolve) => setTimeout(resolve, 1000).unref?.());
      // Promise.resolve().then also turns a synchronous throw into a rejection.
      const dbClose = Promise.resolve()
        .then(() => deps.closeDatabase())
        .catch(() => undefined);
      void Promise.race([dbClose, dbTimer]).finally(() => deps.exit(1));
    }, deps.timeoutMs ?? SHUTDOWN_TIMEOUT_MS);
    timer.unref?.();

    let code = 0;
    try {
      deps.stopScheduler();
      // Idle keep-alive sockets would hold server.close() (also run by Socket.IO) open until the deadline.
      for (const server of deps.servers) server.closeIdleConnections?.();
      // Socket.IO's close() also closes the HTTP server it is attached to and drops its clients.
      await deps.closeSocketIO();
      await Promise.all(deps.servers.map(closeServer));
      await deps.closeDatabase();
    } catch (err) {
      deps.log(
        `Error during shutdown: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`
      );
      code = 1;
    }
    clearTimeout(timer);
    deps.exit(code);
  };
}
