import { AchievementAccountSync } from "./AchievementAccountSync";

/** GOG's own sign-in page; it ends on a page whose address carries the one-time code. */
const GOG_LOGIN_URL =
  "https://auth.gog.com/auth?client_id=46899977096215655&redirect_uri=https%3A%2F%2Fembed.gog.com%2Fon_login_success%3Forigin%3Dclient&response_type=code&layout=client2";

/** Sign in to GOG once, turn the GOG achievement sync on or off and run it on demand. */
export function GogAchievementsSync() {
  return (
    <AchievementAccountSync
      idPrefix="gog-achievements"
      apiPath="/api/gog-achievements"
      label="GOG"
      secretLabel="Address after GOG sign-in"
      secretBodyKey="login"
      saveHint="Sign in to GOG and paste the address above to use this."
      description={
        <>
          Track the achievement progress of your GOG games. GOG has no public achievements API, so
          this uses the same unofficial endpoints as the GOG Galaxy client and could stop working if
          GOG changes them. First, open{" "}
          <a
            href={GOG_LOGIN_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline-offset-4 hover:underline"
          >
            GOG&apos;s sign-in page
          </a>{" "}
          and sign in. Then copy the whole address from the address bar and paste it below (the page
          may look empty or show an error, which is expected). Questarr keeps only a renewable
          sign-in token, encrypted, never your password. A game is matched by its title and a PC
          platform.
        </>
      }
    />
  );
}
