import { IStorage } from "../storage.js";
import { InsertPathMapping, PathMapping } from "../../shared/schema.js";
import { logger } from "../logger.js";
import path from "node:path";
import fs from "fs-extra";

// The deepest existing ancestor of a path, resolved through symlinks, plus the part that does
// not exist yet. A missing child below a link that leaves its folder is caught that way too.
async function canonicalWithMissingTail(target: string): Promise<string> {
  let current = path.resolve(target);
  let rest = "";
  for (;;) {
    try {
      const real = await fs.realpath(current);
      return rest === "" ? real : path.join(real, rest);
    } catch {
      // An entry that exists but does not resolve is a dangling link: never treat it as a
      // missing folder, or a link to a place that appears later would pass for contained.
      if (
        await fs.lstat(current).then(
          () => true,
          () => false
        )
      ) {
        return path.join(path.dirname(current), "\0dangling-link");
      }
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      rest = rest === "" ? path.basename(current) : path.join(path.basename(current), rest);
      current = parent;
    }
  }
}

function isContained(candidate: string, base: string): boolean {
  // The marker of a dangling link (see canonicalWithMissingTail) is never inside anything.
  if (candidate.includes("\0")) return false;
  const relative = path.relative(base, candidate);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative))
  );
}

// Drive-letter and UNC paths use "\\" as a separator. On POSIX a backslash is an ordinary
// file-name character, so it is only treated as a separator for paths that look Windows-style.
function isWindowsStylePath(value: string): boolean {
  return /^(?:[A-Za-z]:(?:[\\/]|$)|\\\\)/.test(value);
}

function isUncPath(value: string): boolean {
  return value.startsWith("\\\\");
}

type PathKind = "posix" | "drive" | "unc";

function pathKind(value: string): PathKind {
  if (isUncPath(value)) return "unc";
  return isWindowsStylePath(value) ? "drive" : "posix";
}

/** Total order on mappings that tie: longer literal text first, then text, then local path. */
function isPreferredLiteral(candidate: PathMapping, current: PathMapping): boolean {
  if (candidate.remotePath.length !== current.remotePath.length) {
    return candidate.remotePath.length > current.remotePath.length;
  }
  if (candidate.remotePath !== current.remotePath) return candidate.remotePath > current.remotePath;
  return candidate.localPath > current.localPath;
}

function isSeparator(char: string | undefined, windowsStyle: boolean): boolean {
  return char === "/" || (windowsStyle && char === "\\");
}

/** Removes the given separators from both ends with a linear scan (no regex backtracking). */
function trimSeparators(value: string, windowsStyle: boolean, keepRoot = false): string {
  let start = 0;
  let end = value.length;
  if (!keepRoot) {
    while (start < end && isSeparator(value[start], windowsStyle)) start++;
  }
  while (end > start + (keepRoot ? 1 : 0) && isSeparator(value[end - 1], windowsStyle)) end--;
  return value.substring(start, end);
}

/** Collapses repeated separators and drops a trailing one (the root "/" stays). */
function normalizeRemotePath(value: string): string {
  const windowsStyle = isWindowsStylePath(value);
  if (isUncPath(value)) {
    // Keep the UNC root marker: "\\\\server\\share" must never equal the POSIX "/server/share".
    return "//" + trimSeparators(value.replace(/[\\/]+/g, "/"), true);
  }
  const unified = value.replace(windowsStyle ? /[\\/]+/g : /\/+/g, "/");
  return trimSeparators(unified, false, true);
}

/**
 * The part of `original` left after the first `normalizedLength` characters of its normalized
 * form. Only the matched prefix is compared leniently: the rest is a file name chosen by the
 * client and is kept as reported (for POSIX paths that includes any backslash).
 */
function remainderAfterNormalizedPrefix(original: string, normalizedLength: number): string {
  const windowsStyle = isWindowsStylePath(original);
  let emitted = 0;
  let inSeparatorRun = false;
  let start = 0;
  if (isUncPath(original)) {
    // The normalized form starts with a two-character "//" root marker.
    while (isSeparator(original[start], true)) start++;
    emitted = 2;
  }
  for (let i = start; i < original.length; i++) {
    if (emitted === normalizedLength) return original.substring(i);
    const separator = isSeparator(original[i], windowsStyle);
    if (separator && inSeparatorRun) continue;
    inSeparatorRun = separator;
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

  /**
   * True when the path exists as reported and, through any symlinks, sits inside one of the
   * mappings' local folders. Drive-letter and UNC paths only count on a Windows host.
   */
  private async isUsableLocalPath(value: string, mappings: PathMapping[]): Promise<boolean> {
    if (!path.isAbsolute(value)) return false;
    // "link/../X" opens a different place than path.resolve() makes of it: leave it to the
    // mapping, which refuses a tail that climbs out.
    const separators = pathKind(value) === "posix" ? /\// : /[\\/]/;
    if (value.split(separators).includes("..")) return false;
    if (pathKind(value) !== "posix" && process.platform !== "win32") return false;
    const resolved = path.resolve(value);
    const lexicallyInside = mappings.some((m) => isContained(resolved, path.resolve(m.localPath)));
    if (!lexicallyInside || !(await fs.pathExists(value))) return false;
    const canonical = await canonicalWithMissingTail(resolved);
    for (const m of mappings) {
      const root = await canonicalWithMissingTail(m.localPath);
      if (isContained(canonical, root)) return true;
    }
    return false;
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
    const normalizedRemote = normalizeRemotePath(remotePath);

    const candidates = mappings.filter((m) => {
      if (!m.remoteHost) return true; // Generic mapping applies to all
      if (remoteHost && m.remoteHost === remoteHost) return true; // Host matches
      return false; // Host defined but doesn't match
    });

    // Pass 1 is the original strict rule: a literal prefix match, longest first. Whatever
    // already matched keeps resolving to the same mapping, so no download moves to another
    // mount. Pass 2 only runs for paths nothing matched literally, which used to be
    // refused, and compares separators leniently.
    let bestMatch: PathMapping | null = null;
    for (const mapping of candidates) {
      const prefix = mapping.remotePath.endsWith("/")
        ? mapping.remotePath
        : mapping.remotePath + "/";
      if (remotePath === mapping.remotePath || remotePath.startsWith(prefix)) {
        if (!bestMatch || isPreferredLiteral(mapping, bestMatch)) bestMatch = mapping;
      }
    }

    let bestMatchLength = bestMatch ? normalizeRemotePath(bestMatch.remotePath).length : -1;
    const matchedLiterally = bestMatch !== null;
    // A path that already names an existing item inside a configured local root is usable as
    // reported (the downloader and Questarr share that mount). The lenient pass must not swap it
    // for a different item under a mapping's local folder, so it only runs for the others.
    if (!bestMatch && !(await this.isUsableLocalPath(remotePath, mappings))) {
      for (const mapping of candidates) {
        // A POSIX, drive-letter and UNC path are different namespaces: never match across.
        if (pathKind(mapping.remotePath) !== pathKind(remotePath)) continue;
        const normalizedMapping = normalizeRemotePath(mapping.remotePath);
        const prefix = normalizedMapping.endsWith("/")
          ? normalizedMapping
          : normalizedMapping + "/";
        if (normalizedRemote === normalizedMapping || normalizedRemote.startsWith(prefix)) {
          // Longest prefix wins; equal prefixes are decided by the literal text, so the
          // choice never depends on row order.
          if (
            normalizedMapping.length > bestMatchLength ||
            (normalizedMapping.length === bestMatchLength &&
              bestMatch &&
              isPreferredLiteral(mapping, bestMatch))
          ) {
            bestMatch = mapping;
            bestMatchLength = normalizedMapping.length;
          }
        }
      }
    }

    if (bestMatch) {
      // Replace the matched remote prefix with the local path, using OS-native path separators.
      const relative = remainderAfterNormalizedPrefix(remotePath, bestMatchLength);
      const windowsStyle = isWindowsStylePath(remotePath);
      // A Windows-style tail is a nested path: its separators become "/" so the local
      // path has real directories. A POSIX tail keeps backslashes as file-name characters.
      const cleanRelative = trimSeparators(
        windowsStyle ? relative.replace(/[\\/]+/g, "/") : relative,
        windowsStyle
      );
      // A POSIX name that starts or ends with a backslash used to lose it, and now keeps it.
      // Which of the two folders is meant cannot be told, so neither is picked.
      if (!windowsStyle && (cleanRelative.startsWith("\\") || cleanRelative.endsWith("\\"))) {
        throw new Error(
          "Refusing to process a path whose name starts or ends with a backslash: it could " +
            "mean two different folders. Confirm the source manually."
        );
      }
      const localBasePath = path.resolve(bestMatch.localPath);
      const localPath = path.join(localBasePath, cleanRelative);

      // The remote path segment past the mapping prefix is reported by the download
      // client and can carry attacker-influenced "../" sequences (e.g. from a release
      // name); confine the joined result to the mapped base so it can't escape it.
      const fromBase = path.relative(localBasePath, localPath);
      const isWithinBase =
        fromBase === "" ||
        (fromBase !== ".." && !fromBase.startsWith(".." + path.sep) && !path.isAbsolute(fromBase));
      if (!isWithinBase) {
        // Importing the whole mapped directory instead would hand the pipeline far more than
        // the download the client reported, so refuse the path.
        logger.warn(
          { remotePath, remoteHost, localPath, localBasePath },
          "[PathMappingService] Translated path escaped mapping base — refusing it"
        );
        throw new Error("Refusing to process a path that escapes its downloader path mapping");
      }
      const isWindowsHost = process.platform === "win32";
      const nativeBackslash = !windowsStyle && isWindowsHost && relative.includes("\\");
      // A Windows-style report on a POSIX host used to name one flat file with backslashes in
      // its name; it now names nested folders. If the flat name really exists, which one is
      // meant cannot be told, so neither is picked.
      // The probe only looks inside the mapped folder, so it cannot tell whether anything
      // outside the configured roots exists.
      let flatNameExists = false;
      if (matchedLiterally && windowsStyle && !isWindowsHost && relative.includes("\\")) {
        const flat = path.join(localBasePath, trimSeparators(relative, false));
        flatNameExists =
          isContained(
            await canonicalWithMissingTail(flat),
            await canonicalWithMissingTail(localBasePath)
          ) && (await fs.pathExists(flat));
      }
      if (flatNameExists) {
        throw new Error(
          "Refusing to process a path that could mean two different items: a file with " +
            "backslashes in its name exists. Confirm the source manually."
        );
      }
      if (!matchedLiterally || (windowsStyle && relative.includes("\\")) || nativeBackslash) {
        // A path the lenient pass admitted, or whose backslashes became folders, is read
        // differently than before: a symlink inside the mapped folder must not lead it to another
        // mount, even below a part that does not exist yet. The mapped folder itself may be a
        // symlink (a NAS mount).
        const canonicalBase = await canonicalWithMissingTail(localBasePath);
        const canonicalLocal = await canonicalWithMissingTail(localPath);
        let allowed = isContained(canonicalLocal, canonicalBase);
        if (!allowed && nativeBackslash && matchedLiterally) {
          // On a Windows host this spelling already meant folders before, so a link into
          // another configured mount keeps working; only a link out of every mount is refused.
          for (const m of mappings) {
            const root = await canonicalWithMissingTail(path.resolve(m.localPath));
            if (isContained(canonicalLocal, root)) {
              allowed = true;
              break;
            }
          }
        }
        if (!allowed) {
          throw new Error("Refusing to process a path that escapes its downloader path mapping");
        }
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
