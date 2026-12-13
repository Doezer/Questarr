import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getLogFilePath } from "../log-path.js";

describe("getLogFilePath", () => {
  const original = process.env.LOG_FILE;
  const originalFallback = process.env.LOG_FILE_FALLBACK;

  afterEach(() => {
    if (original === undefined) delete process.env.LOG_FILE;
    else process.env.LOG_FILE = original;
    if (originalFallback === undefined) delete process.env.LOG_FILE_FALLBACK;
    else process.env.LOG_FILE_FALLBACK = originalFallback;
  });

  it("defaults to server.log in the working directory", () => {
    delete process.env.LOG_FILE;
    delete process.env.LOG_FILE_FALLBACK;
    expect(getLogFilePath()).toBe(path.resolve(process.cwd(), "server.log"));
  });

  it("honors LOG_FILE", () => {
    process.env.LOG_FILE = "/app/data/server.log";
    expect(getLogFilePath()).toBe(path.resolve("/app/data/server.log"));
  });

  it("ignores a blank LOG_FILE", () => {
    process.env.LOG_FILE = "   ";
    delete process.env.LOG_FILE_FALLBACK;
    expect(getLogFilePath()).toBe(path.resolve(process.cwd(), "server.log"));
  });

  it("uses LOG_FILE_FALLBACK only when LOG_FILE is unset or blank", () => {
    process.env.LOG_FILE_FALLBACK = "/app/data/server.log";
    process.env.LOG_FILE = "/custom/app.log";
    expect(getLogFilePath()).toBe(path.resolve("/custom/app.log"));
    process.env.LOG_FILE = "  ";
    expect(getLogFilePath()).toBe(path.resolve("/app/data/server.log"));
    delete process.env.LOG_FILE;
    expect(getLogFilePath()).toBe(path.resolve("/app/data/server.log"));
  });
});
