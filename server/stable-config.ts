import { storage } from "./storage.js";

/**
 * Reads several system_config keys until two passes agree, so a save that lands in between can't
 * pair, say, the old URL with the new password. Throws when the values never settle.
 */
export async function readStableConfig(
  keys: readonly string[],
  unstable: () => Error
): Promise<(string | undefined)[]> {
  const readAll = () => Promise.all(keys.map((key) => storage.getSystemConfig(key)));
  let values = await readAll();
  let stable = false;
  for (let attempt = 0; attempt < 3 && !stable; attempt++) {
    const again = await readAll();
    stable = again.every((value, index) => value === values[index]);
    values = again;
  }
  if (!stable) throw unstable();
  return values;
}
