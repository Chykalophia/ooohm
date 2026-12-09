import { APIError } from "better-auth/api";
import { CLIENT_ADDRESS_HEADER } from "@/lib/client-address";

/**
 * The parts of the Better Auth config that keep OOOhm invite-only and its sign-in limits
 * honest. Kept apart from `auth.ts` (which needs the env and the app's database) so tests
 * can build a Better Auth instance with exactly these settings.
 */

/**
 * Google sign-in for people who already have an account. `disableSignUp` is the setting
 * that refuses every new user: `disableImplicitSignUp` alone still lets a caller create
 * one by sending `requestSignUp: true` to `/sign-in/social` (Better Auth computes
 * `disableImplicitSignUp && !requestSignUp || options.disableSignUp`).
 */
export function googleSignIn(clientId: string, clientSecret: string) {
  return { clientId, clientSecret, disableSignUp: true, disableImplicitSignUp: true } as const;
}

/** Thrown by {@link refuseNewUsers}. */
export const SIGN_UP_DISABLED = "SIGN_UP_DISABLED";

/**
 * `databaseHooks.user`: Better Auth never creates a user. People are created by admins,
 * the seed and the importers, which write the table directly; so any create that reaches
 * Better Auth's adapter came from a sign-in path, and is refused whatever its settings.
 */
export const refuseNewUsers = {
  create: {
    before: async (): Promise<never> => {
      throw new APIError("FORBIDDEN", { code: SIGN_UP_DISABLED, message: "OOOhm is invite-only: sign-up is disabled." });
    },
  },
};

/** Lets an invited user who first used a magic link later sign in with Google (same, verified email). */
export const accountLinking = { enabled: true, trustedProviders: ["google"] };

/**
 * `advanced.ipAddress`: Better Auth reads the client's address (its rate-limit key, and a
 * session's recorded address) only from the header the auth route sets from
 * `TRUSTED_PROXY_HOPS` (`withClientAddress`), never from `X-Forwarded-For`, which the
 * client can write. When there is no trusted address the header is absent, and Better
 * Auth's limiter counts every caller in one shared bucket per path.
 */
export const authIpAddress = { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] };
