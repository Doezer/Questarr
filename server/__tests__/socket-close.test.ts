import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { logEmitter } from "../log-events.js";
import { closeSocketIO, setupSocketIO } from "../socket.js";

describe("closeSocketIO", () => {
  it("closes the server and keeps the log-line listener safe during shutdown", async () => {
    const server = createServer();
    setupSocketIO(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    await closeSocketIO();
    expect(server.listening).toBe(false);

    // Shutdown itself logs; the listener must not throw once Socket.IO is closed.
    expect(() => logEmitter.emit("line", "log written during shutdown")).not.toThrow();
  });
});
