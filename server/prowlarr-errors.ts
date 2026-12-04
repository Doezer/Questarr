/**
 * Prowlarr could not give the indexer list: it answered with an error (a bad key, a wrong
 * URL, an outage), or it could not be reached or answered with something unreadable
 * (status 0).
 */
export class ProwlarrRequestError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string
  ) {
    super(
      status === 0
        ? `Could not reach Prowlarr: ${reason}`
        : `Failed to fetch indexers from Prowlarr: ${reason || status}`
    );
    this.name = "ProwlarrRequestError";
  }

  get isAuthFailure(): boolean {
    return this.status === 401 || this.status === 403;
  }

  /** The answer shown to the user for this failure. */
  get userMessage(): string {
    if (this.isAuthFailure) {
      return "Prowlarr rejected the API key. Check it under Prowlarr > Settings > General.";
    }
    if (this.status === 0) {
      return `Could not reach Prowlarr (${this.reason}). Check the URL and that Prowlarr is running.`;
    }
    return `Prowlarr answered with an error (HTTP ${this.status}). Check that it is running and the URL is right.`;
  }
}
