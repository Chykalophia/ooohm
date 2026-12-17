import "server-only";
import { eq } from "drizzle-orm";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { magicLink } from "better-auth/plugins";
import { passkey } from "@better-auth/passkey";
import { headers } from "next/headers";
import { cache } from "react";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { db, schema } from "@/db";
import { type Actor, toActor } from "@/domain/actor";
import { DEFAULT_COLOR_MODE } from "@/domain/color-mode";
import { accountLinking, authIpAddress, googleSignIn, refuseNewUsers } from "@/lib/auth-policy";
import { env, googleEnabled } from "@/lib/env";
import { createLinkCapture, inviteLinkRequest } from "@/lib/link-capture";
import { log } from "@/lib/log";
import { passkeyRelyingParty } from "@/lib/passkey-rp";
import { sendMail } from "@/lib/mail";
import { DEFAULT_EMAIL_ACCENT, type EmailAccent, emailAccent } from "@/lib/email-layout";
import { taintObject } from "@/lib/taint";
import { renderSignInEmail, SIGN_IN_LINK_MINUTES } from "@/lib/sign-in-email";
import { discardSignInLink, mayEmailSignInLink } from "@/lib/sign-in-throttle";

/** Sign-in links requested by `issueSignInLink`, handed back instead of emailed. */
const linkCapture = createLinkCapture();

/** The company's accent and logo for a sign-in email; the default teal and wordmark if it can't be read, so the link still goes out. */
async function signInAccent(companyId: string | null): Promise<EmailAccent> {
  if (!companyId) return DEFAULT_EMAIL_ACCENT;
  try {
    const [company] = await db
      .select({
        theme: schema.companies.theme,
        accentColor: schema.companies.accentColor,
        name: schema.companies.name,
        logoSha256: schema.companies.logoSha256,
        logoType: schema.companies.logoType,
        logoWidth: schema.companies.logoWidth,
        logoHeight: schema.companies.logoHeight,
      })
      .from(schema.companies)
      .where(eq(schema.companies.id, companyId));
    return emailAccent(company, env.BETTER_AUTH_URL);
  } catch (err) {
    log.warn({ err }, "email_accent_read_failed");
    return DEFAULT_EMAIL_ACCENT;
  }
}

/**
 * OOOhm is invite-only: people sign in with an account an admin created for them.
 * Neither magic links nor Google sign-in will create new users (`disableSignUp` on
 * both, and `refuseNewUsers` refuses any user Better Auth itself would create).
 */
export const auth = betterAuth({
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  // Admins own people's names: a self-chosen name would reach approvers' inboxes and
  // emails, where it could impersonate a coworker or pose as instructions.
  disabledPaths: ["/update-user"],
  // Sign-in limits key on the address TRUSTED_PROXY_HOPS trusts (set by the auth route);
  // with no trusted proxy they are off rather than one company-wide bucket.
  advanced: { ipAddress: authIpAddress(env.TRUSTED_PROXY_HOPS) },
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: {
      user: schema.user,
      session: schema.session,
      account: schema.account,
      verification: schema.verification,
      passkey: schema.passkey,
    },
  }),
  user: {
    // Set by admins and the seed script, never by the person signing in.
    additionalFields: {
      companyId: { type: "string", required: false, input: false },
      departmentId: { type: "string", required: false, input: false },
      managerId: { type: "string", required: false, input: false },
      role: { type: "string", required: false, defaultValue: "employee", input: false },
      canSelfApprove: { type: "boolean", required: false, defaultValue: false, input: false },
      isActive: { type: "boolean", required: false, defaultValue: true, input: false },
      // Read here so every page gets it with the session; changed on the account page.
      colorMode: { type: "string", required: false, defaultValue: DEFAULT_COLOR_MODE, input: false },
    },
  },
  databaseHooks: {
    user: refuseNewUsers,
    session: {
      create: {
        // Deactivated people get no new session from any sign-in method, including a
        // magic link sent before they were deactivated. Returning false aborts the create.
        before: async (session) => {
          const [owner] = await db
            .select({ isActive: schema.user.isActive })
            .from(schema.user)
            .where(eq(schema.user.id, session.userId));
          return owner?.isActive ? undefined : false;
        },
      },
    },
  },
  socialProviders: googleEnabled
    ? {
        google: googleSignIn(env.GOOGLE_CLIENT_ID!, env.GOOGLE_CLIENT_SECRET!),
      }
    : undefined,
  account: { accountLinking },
  plugins: [
    magicLink({
      disableSignUp: true,
      expiresIn: 60 * SIGN_IN_LINK_MINUTES,
      sendMagicLink: async ({ email, url, token, metadata }) => {
        if (linkCapture.intercept(metadata, url)) return;
        // The API answers 200 for every address, so it can't be used to discover who
        // works here. The lookup and the send both run after the response is sent:
        // awaiting them would make real accounts answer measurably slower (timing leak),
        // and a send failure would turn into a 500 only for real users.
        after(async () => {
          try {
            const [existing] = await db
              .select({ isActive: schema.user.isActive, companyId: schema.user.companyId })
              .from(schema.user)
              .where(eq(schema.user.email, email.toLowerCase()));
            // Only email people who have an active account, never strangers. A link that
            // is not sent is deleted at once: it can never be used, a stranger's address is
            // not kept, and a refused request never counts against the cap below.
            if (!existing?.isActive) {
              await discardSignInLink(db, token);
              return;
            }
            // Per recipient, in the database: Better Auth's own limit is per client and per instance.
            if (!(await mayEmailSignInLink(db, email, token, new Date()))) {
              await discardSignInLink(db, token);
              log.warn({}, "magic_link_throttled");
              return;
            }

            await sendMail({ to: email, ...renderSignInEmail(url, await signInAccent(existing.companyId)) });
          } catch (err) {
            log.error({ err }, "magic_link_send_failed");
            // A link that never arrived must not count against the cap once mail recovers.
            await discardSignInLink(db, token).catch((e) => log.error({ err: e }, "magic_link_discard_failed"));
          }
        });
      },
    }),
    // Passkeys are added from the account page, so only by someone already signed in
    // (requireSession): a passkey never creates an account, and invite-only holds.
    passkey({
      rpName: "OOOhm",
      ...passkeyRelyingParty(env.BETTER_AUTH_URL, env.PASSKEY_RP_ID),
      registration: { requireSession: true },
    }),
    nextCookies(), // must stay last
  ],
});

export type Session = typeof auth.$Infer.Session;

/**
 * A sign-in link for an existing account, made by Better Auth's own magic-link
 * endpoint (same token store, 15-minute expiry, single use, `disableSignUp`) but
 * returned rather than emailed, so an invite can carry it in its own message.
 * Server-side only: nothing reachable over HTTP can ask for it. A failed link (expired,
 * used) lands on `/sign-in`, which says so.
 *
 * @throws Error when Better Auth did not produce a link.
 */
export async function issueSignInLink(email: string): Promise<string> {
  return linkCapture.issue((key) => auth.api.signInMagicLink({ body: inviteLinkRequest(email, key), headers: new Headers() }));
}

/** What React says when a page hands the whole signed-in user to a Client Component. */
export const SIGNED_IN_USER_TAINT = "Do not pass the whole signed-in user to a Client Component. Pass the fields it needs.";

/**
 * The signed-in, active user, or `null`. For route handlers, which answer 401 rather than redirect.
 *
 * Read once per render: the root layout (for the theme) and the page share one session
 * lookup. Outside a render (route handlers, server actions) every call reads afresh.
 */
export const currentUser = cache(async (): Promise<Session["user"] | null> => {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session || session.user.isActive === false) return null;
  return taintObject(SIGNED_IN_USER_TAINT, session.user);
});

/** Data access layer entry point: the signed-in user, or a redirect to /sign-in. */
export async function requireUser() {
  const user = await currentUser();
  if (!user) redirect("/sign-in");
  return user;
}

/**
 * The signed-in user plus the `Actor` that services act for. `actor` is `null` while
 * the user is not attached to a company; such a user can sign in but not act.
 * Redirects to /sign-in when there is no active session.
 */
export async function requireActor(): Promise<{ user: Session["user"]; actor: Actor | null }> {
  const user = await requireUser();
  return { user, actor: toActor(user) };
}
