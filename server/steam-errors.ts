/** Why a request for a player's data failed. */
export type SteamFailure = "key_rejected" | "private" | "rate_limited" | "unreachable";

/** Carries no request detail on purpose: Steam request URLs contain the API key. */
export class SteamRequestError extends Error {
  constructor(
    readonly reason: SteamFailure,
    message: string
  ) {
    super(message);
  }
}
