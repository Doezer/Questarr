import { storage } from "./storage.js";

/**
 * Reads several system_config keys in one query, so related values (say the URL and the password)
 * always come from the same committed state and a save that lands meanwhile can't mix them.
 */
export function readConfigSnapshot(keys: readonly string[]): Promise<(string | undefined)[]> {
  return storage.getSystemConfigs(keys);
}
