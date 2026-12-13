import "server-only";
import { APIError } from "better-auth/api";
import { toNextJsHandler } from "better-auth/next-js";
import { CLIENT_ADDRESS_HEADER, withClientAddress } from "@/lib/client-address";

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
 * `advanced.ipAddress` for `TRUSTED_PROXY_HOPS`. Better Auth reads the client's address
 * (its rate-limit key, and a session's recorded address) only from the header the auth
 * route sets (`withClientAddress`), never from `X-Forwarded-For`, which the client can write.
 *
 * With no trusted proxy (0) there is no address to key on, and Better Auth would count
 * every caller in one bucket per path: its 5-a-minute magic-link rule would then let one
 * stranger (or six colleagues) lock the whole company out of signing in. The app's own
 * shared buckets only ever count failures (feed and API misses), never a real sign-in, and
 * Better Auth's limiter cannot tell them apart; so at 0 IP tracking is off, which turns its
 * per-IP limiter off (`rate-limiter/index.mjs`: no IP and `disableIpTracking` means no rule).
 * What still holds: sign-in emails are capped per recipient in the database
 * (`sign-in-throttle.ts`), only active people are ever emailed, links are single use and
 * unguessable, and passkeys and Google cannot be brute-forced.
 */
export function authIpAddress(trustedProxyHops: number) {
  return { ipAddressHeaders: [CLIENT_ADDRESS_HEADER], disableIpTracking: trustedProxyHops < 1 };
}

/**
 * The auth route's handlers: every request reaches Better Auth with
 * {@link CLIENT_ADDRESS_HEADER} set from the address `trustedProxyHops` trusts, or
 * removed when there is none (`withClientAddress`), so its sign-in limits key on that
 * and never on a client-written `X-Forwarded-For` ({@link authIpAddress}).
 */
export function authRouteHandlers(handler: (request: Request) => Promise<Response>, trustedProxyHops: number) {
  return toNextJsHandler((request: Request) => handler(withClientAddress(request, trustedProxyHops)));
}
