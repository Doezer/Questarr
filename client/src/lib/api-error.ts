/** apiRequest throws "<status>: <body>"; the body is JSON with an `error` field. */
export function apiErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const body = message.replace(/^\d+:\s*/, "");
  try {
    return (JSON.parse(body) as { error?: string }).error ?? body;
  } catch {
    return body;
  }
}
