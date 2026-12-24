/** Why Steam could not be asked for a player's achievements. */
export type SteamAchievementsFailure = "key_rejected" | "private" | "rate_limited" | "unreachable";

/** Carries no request detail on purpose: Steam request URLs contain the API key. */
export class SteamAchievementsError extends Error {
  constructor(
    readonly reason: SteamAchievementsFailure,
    message: string
  ) {
    super(message);
  }
}
