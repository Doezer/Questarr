function isPrimitiveLogValue(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

function shouldPreserveString(key?: string): boolean {
  return key === "message";
}

function truncateString(value: string, key?: string): string {
  return value.length > 50 && !shouldPreserveString(key) ? value.substring(0, 50) + "..." : value;
}

function truncateBeyondDepth(data: unknown, key?: string): unknown {
  if (Array.isArray(data) && data.every(isPrimitiveLogValue)) return data;
  if (isPrimitiveLogValue(data)) return typeof data === "string" ? truncateString(data, key) : data;
  return "[Object/Array]";
}

function truncateArray(data: unknown[], depth: number, key?: string): unknown[] {
  if (data.length > 3) {
    const truncatedItems = data.slice(0, 3).map((item) => truncateLogData(item, depth + 1, key));
    return [...truncatedItems, `... ${data.length - 3} more items`];
  }
  return data.map((item) => truncateLogData(item, depth + 1, key));
}

function truncateObject(dict: Record<string, unknown>, depth: number): Record<string, unknown> {
  const newObj: Record<string, unknown> = {};
  const keys = Object.keys(dict);
  const maxKeys = 5;

  for (const key of keys.slice(0, maxKeys)) {
    newObj[key] = truncateLogData(dict[key], depth + 1, key);
  }

  if (keys.length > maxKeys) {
    newObj._truncated = `... ${keys.length - maxKeys} more keys`;
  }
  return newObj;
}

export function truncateLogData(data: unknown, depth = 0, key?: string): unknown {
  if (!data) return data;
  if (depth > 2) return truncateBeyondDepth(data, key);
  if (Array.isArray(data)) return truncateArray(data, depth, key);
  if (typeof data === "object") return truncateObject(data as Record<string, unknown>, depth);
  if (typeof data === "string") return truncateString(data, key);
  return data;
}
