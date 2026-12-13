import path from "node:path";

/**
 * Location of the server log file. Defaults to `server.log` in the working directory;
 * `LOG_FILE` overrides it (the container entrypoint points it at the data directory
 * when it runs as a non-root user that cannot write to the app directory).
 */
export function getLogFilePath(): string {
  const configured = process.env.LOG_FILE?.trim();
  return path.resolve(process.cwd(), configured || "server.log");
}
