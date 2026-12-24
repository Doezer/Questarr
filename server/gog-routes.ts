import { createAccountRoutes } from "./achievement-account-routes.js";
import { GogAuthError, GogRequestError } from "./gog.js";
import { GOG_LOGIN_PREFIX, gogAccount, gogCredentialsSchema } from "./gog-sync.js";

export const gogRoutes = createAccountRoutes({
  basePath: "/api/gog-achievements",
  label: "GOG",
  account: gogAccount,
  credentialsSchema: gogCredentialsSchema,
  toSaveInput: (input) => ({
    secret: input.login === undefined ? undefined : `${GOG_LOGIN_PREFIX}${input.login}`,
  }),
  invalidInputMessage: "Paste the address GOG ended on after you signed in (it contains code=).",
  secretRequiredMessage: "Sign in to GOG, then paste the address it ended on.",
  unavailableMessage: "Connect your GOG account first.",
  isAuthError: (error) => error instanceof GogAuthError,
  isRequestError: (error) => error instanceof GogRequestError,
});
