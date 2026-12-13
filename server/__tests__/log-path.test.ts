import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getLogFilePath } from "../log-path.js";

describe("getLogFilePath", () => {
  const original = process.env.LOG_FILE;

  afterEach(() => {
    if (original === undefined) delete process.env.LOG_FILE;
    else process.env.LOG_FILE = original;
  });

  it("defaults to server.log in the working directory", () => {
    delete process.env.LOG_FILE;
    expect(getLogFilePath()).toBe(path.resolve(process.cwd(), "server.log"));
  });

  it("honors LOG_FILE", () => {
    process.env.LOG_FILE = "/app/data/server.log";
    expect(getLogFilePath()).toBe(path.resolve("/app/data/server.log"));
  });

  it("ignores a blank LOG_FILE", () => {
    process.env.LOG_FILE = "   ";
    expect(getLogFilePath()).toBe(path.resolve(process.cwd(), "server.log"));
  });
});
