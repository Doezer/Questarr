/** Prowlarr answered, but not with the indexer list: a bad key, a wrong URL or an outage. */
export class ProwlarrRequestError extends Error {
  constructor(
    readonly status: number,
    statusText: string
  ) {
    super(`Failed to fetch indexers from Prowlarr: ${statusText || status}`);
    this.name = "ProwlarrRequestError";
  }

  get isAuthFailure(): boolean {
    return this.status === 401 || this.status === 403;
  }
}
