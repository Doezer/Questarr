import path from "node:path";
import type { Request, Response } from "express";
import { storage } from "./storage.js";
import type { User } from "../shared/schema.js";

/**
 * Resolves `filePath` and asserts it stays within `dir` (also resolved), throwing otherwise.
 * Game ids are UUID-validated and file names are server-generated, so traversal isn't reachable in
 * practice; this is defense in depth for every filesystem operation on user-uploaded media.
 */
export function resolveWithinDir(dir: string, filePath: string): string {
  const resolvedDir = path.resolve(dir);
  const resolvedPath = path.resolve(filePath);
  if (resolvedPath !== resolvedDir && !resolvedPath.startsWith(resolvedDir + path.sep)) {
    throw new Error("Resolved path escapes its media directory");
  }
  return resolvedPath;
}

/** Verifies the game exists and belongs to the requesting user; answers 404 otherwise. */
export async function requireOwnedGame(req: Request, res: Response): Promise<string | null> {
  const { id } = req.params as { id: string };
  const user = req.user as User;
  const game = await storage.getGame(id);
  if (!game || game.userId !== user.id) {
    res.status(404).json({ error: "Game not found" });
    return null;
  }
  return id;
}
