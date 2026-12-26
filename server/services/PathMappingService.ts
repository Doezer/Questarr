import { IStorage } from "../storage.js";
import { InsertPathMapping, PathMapping } from "../../shared/schema.js";
import { logger } from "../logger.js";
import path from "node:path";

/** Unifies separators, collapses repeated ones and drops a trailing one (the root "/" stays). */
function normalizeRemotePath(value: string): string {
  const unified = value.replace(/[\\/]+/g, "/");
  return unified.length > 1 ? unified.replace(/\/+$/, "") : unified;
}

/**
 * The part of `original` left after the first `normalizedLength` characters of its normalized
 * form. Only the matched prefix is compared leniently: the tail is a file name chosen by the
 * client, where a backslash is a legal character on POSIX, so it is kept verbatim.
 */
function remainderAfterNormalizedPrefix(original: string, normalizedLength: number): string {
  let emitted = 0;
  let inSeparatorRun = false;
  for (let i = 0; i < original.length; i++) {
    if (emitted === normalizedLength) return original.substring(i);
    const isSeparator = original[i] === "/" || original[i] === "\\";
    if (isSeparator && inSeparatorRun) continue;
    inSeparatorRun = isSeparator;
    emitted++;
  }
  return "";
}

export class PathMappingService {
  constructor(private readonly storage: IStorage) {}

  async getAllMappings(): Promise<PathMapping[]> {
    return this.storage.getPathMappings();
  }

  // The set of local filesystem roots a translated download path is allowed to live
  // under. translatePath() already confines its own output to one of these (or passes
  // the remote path through unchanged when none are configured — there's no local root
  // to restrict to in that case, so callers should treat an empty result as "no
  // restriction possible," matching that same trust model rather than fighting it.
  async getConfiguredRoots(): Promise<string[]> {
    const mappings = await this.storage.getPathMappings();
    return [...new Set(mappings.map((m) => path.resolve(m.localPath)))];
  }

  async addMapping(mapping: InsertPathMapping): Promise<PathMapping> {
    return this.storage.addPathMapping(mapping);
  }

  async updateMapping(
    id: string,
    updates: Partial<InsertPathMapping>
  ): Promise<PathMapping | undefined> {
    return this.storage.updatePathMapping(id, updates);
  }

  async removeMapping(id: string): Promise<boolean> {
    return this.storage.removePathMapping(id);
  }

  async translatePath(remotePath: string, remoteHost?: string | null): Promise<string> {
    const mappings = await this.storage.getPathMappings();
    // Find the mapping with the longest matching remotePath prefix (most specific match wins).
    // Separators are compared leniently (see normalizeRemotePath): clients such as rTorrent
    // report paths with doubled or trailing slashes, and users type mappings with a trailing
    // slash, so a strict string prefix test silently failed to match and let the untranslated
    // remote path through to the "outside the configured downloader roots" check.
    let bestMatch: PathMapping | null = null;
    const normalizedRemote = normalizeRemotePath(remotePath);

    const candidates = mappings.filter((m) => {
      if (!m.remoteHost) return true; // Generic mapping applies to all
      if (remoteHost && m.remoteHost === remoteHost) return true; // Host matches
      return false; // Host defined but doesn't match
    });

    let bestMatchLength = -1;
    for (const mapping of candidates) {
      const normalizedMapping = normalizeRemotePath(mapping.remotePath);
      const prefix = normalizedMapping.endsWith("/") ? normalizedMapping : normalizedMapping + "/";
      if (normalizedRemote === normalizedMapping || normalizedRemote.startsWith(prefix)) {
        if (normalizedMapping.length > bestMatchLength) {
          bestMatch = mapping;
          bestMatchLength = normalizedMapping.length;
        }
      }
    }

    if (bestMatch) {
      // Replace the matched remote prefix with the local path, using OS-native path separators.
      const relative = remainderAfterNormalizedPrefix(remotePath, bestMatchLength);
      const cleanRelative = relative.replace(/^[/\\]+|[/\\]+$/g, "");
      const localBasePath = path.resolve(bestMatch.localPath);
      const localPath = path.join(localBasePath, cleanRelative);

      // The remote path segment past the mapping prefix is reported by the download
      // client and can carry attacker-influenced "../" sequences (e.g. from a release
      // name); confine the joined result to the mapped base so it can't escape it.
      const isWithinBase =
        localPath === localBasePath || localPath.startsWith(localBasePath + path.sep);
      if (!isWithinBase) {
        logger.warn(
          { remotePath, remoteHost, localPath, localBasePath },
          "[PathMappingService] Translated path escaped mapping base — falling back to base path"
        );
        return localBasePath;
      }

      logger.debug(
        {
          remotePath,
          remoteHost,
          localPath,
          rule: `${bestMatch.remotePath} → ${bestMatch.localPath}`,
        },
        "[PathMappingService] Mapped path"
      );
      return localPath;
    }

    if (mappings.length > 0) {
      logger.warn(
        { remotePath, remoteHost, mappingCount: mappings.length },
        "[PathMappingService] No mapping matched — passing path through unchanged"
      );
    } else {
      logger.debug({ remotePath }, "[PathMappingService] No path mappings configured");
    }
    return remotePath;
  }
}
