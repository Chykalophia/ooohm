/**
 * Google sign-in never creates a user, even when the caller asks for sign-up.
 *
 * Drives Better Auth's real endpoints (both the id-token sign-in and the redirect
 * flow's callback) against a migrated database, with the app's own Google settings and
 * user hook (`src/lib/auth-policy.ts`). Only Google itself is stubbed: the id token is
 * accepted without checking Google's keys, the code exchange answers locally, and the
 * profile names whichever email the test chooses.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { Database } from "@/db/types";
import { accountLinking, googleSignIn, refuseNewUsers } from "@/lib/auth-policy";
import { seedCompany } from "./fixtures";
import { createTestDatabase, skip, type TestDatabase } from "./harness";

const BASE = "http://localhost:3000";

/** A Better Auth instance wired as the app wires Google, minus the network. `hook: false` leaves out the backstop. */
function authFor(db: Database, profileEmail: () => string, { hook = true } = {}) {
  const auth = betterAuth({
    baseURL: BASE,
    secret: "test-secret-that-is-long-enough-for-better-auth",
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: { user: schema.user, session: schema.session, account: schema.account, verification: schema.verification },
    }),
    user: {
      additionalFields: {
        companyId: { type: "string", required: false, input: false },
        role: { type: "string", required: false, defaultValue: "employee", input: false },
        isActive: { type: "boolean", required: false, defaultValue: true, input: false },
      },
    },
    databaseHooks: hook ? { user: refuseNewUsers } : undefined,
    socialProviders: {
      google: {
        ...googleSignIn("client-id", "client-secret"),
        // Stand-ins for Google: accept any id token and describe the chosen person.
        verifyIdToken: async () => true,
        getUserInfo: async () => ({
          user: { email: profileEmail(), name: "Someone", emailVerified: true },
          // The Google account id comes from the profile's `sub`; nothing else is read.
          data: { sub: `google-${profileEmail()}` } as never,
        }),
      },
    },
    account: { accountLinking },
    logger: { disabled: true },
  });
  return auth;
}

/** The redirect flow: start it with `requestSignUp`, then come back from "Google" with a code. */
async function redirectFlow(auth: ReturnType<typeof authFor>, body: Record<string, unknown>): Promise<string> {
  const ctx = await auth.$context;
  const google = ctx.socialProviders.find((p) => p.id === "google")!;
  google.validateAuthorizationCode = async () => ({ accessToken: "access", idToken: "id-token" });

  const start = await auth.handler(
    new Request(`${BASE}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE },
      body: JSON.stringify({ provider: "google", callbackURL: "/", ...body }),
    }),
  );
  assert.equal(start.status, 200, await start.clone().text());
  const { url } = (await start.json()) as { url: string };
  const state = new URL(url).searchParams.get("state")!;
  const cookie = start.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const back = await auth.handler(new Request(`${BASE}/api/auth/callback/google?code=abc&state=${encodeURIComponent(state)}`, { headers: { cookie } }));
  assert.equal(back.status, 302);
  return back.headers.get("location")!;
}

const idTokenSignIn = (auth: ReturnType<typeof authFor>, body: Record<string, unknown>) =>
  auth.handler(
    new Request(`${BASE}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE },
      body: JSON.stringify({ provider: "google", idToken: { token: "id-token" }, ...body }),
    }),
  );

describe("Google sign-in is for invited people only", { skip }, () => {
  let t: TestDatabase;
  before(async () => {
    t = await createTestDatabase();
  });
  after(async () => {
    await t?.drop();
  });

  const usersNamed = (email: string) => t.db.select().from(schema.user).where(eq(schema.user.email, email));

  for (const hook of [true, false]) {
    const label = hook ? "" : " (provider setting alone)";

    test(`an id token for an unknown address creates no user, even with requestSignUp${label}`, async () => {
      const stranger = `stranger-${randomUUID().slice(0, 8)}@gmail.example`;
      const auth = authFor(t.db, () => stranger, { hook });
      for (const body of [{ requestSignUp: true }, {}]) {
        const res = await idTokenSignIn(auth, body);
        const text = await res.clone().text();
        assert.ok(res.status >= 400, `refused (${res.status}) for ${JSON.stringify(body)}: ${text}`);
        assert.match(text, /sign-?up[ _]disabled/i, "refused because sign-up is off, not for some other reason");
        assert.equal(res.headers.getSetCookie().some((c) => c.includes("session_token=") && !c.includes("session_token=;")), false, "no session");
      }
      assert.deepEqual(await usersNamed(stranger), [], "no user row");
      assert.deepEqual(await t.db.select().from(schema.account).where(eq(schema.account.accountId, `google-${stranger}`)), [], "no account row");
    });

    test(`the redirect flow with requestSignUp creates no user for an unknown address${label}`, async () => {
      const stranger = `stranger-${randomUUID().slice(0, 8)}@gmail.example`;
      const auth = authFor(t.db, () => stranger, { hook });
      const location = await redirectFlow(auth, { requestSignUp: true });
      assert.match(location, /error=signup_disabled/, `sent to the error page because sign-up is off: ${location}`);
      assert.deepEqual(await usersNamed(stranger), [], "no user row");
    });
  }

  test("an invited person still signs in with Google, and their Google account is linked", async () => {
    const co = await seedCompany(t.db, { ana: {} });
    // Better Auth links only to a verified local address, which a first magic-link sign-in sets.
    await t.db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, co.people.ana.id));
    const auth = authFor(t.db, () => co.people.ana.email);

    const res = await idTokenSignIn(auth, { requestSignUp: true });
    assert.equal(res.status, 200, await res.clone().text());
    const { user } = (await res.json()) as { user: { id: string } };
    assert.equal(user.id, co.people.ana.id, "the existing row, not a new one");

    const location = await redirectFlow(auth, {});
    assert.doesNotMatch(location, /error=/, location);

    const accounts = await t.db.select().from(schema.account).where(eq(schema.account.userId, co.people.ana.id));
    assert.deepEqual(
      accounts.map((a) => a.providerId),
      ["google"],
      "linked once",
    );
    assert.equal((await usersNamed(co.people.ana.email)).length, 1);
  });

  test("the backstop refuses any user Better Auth tries to create, whatever the path", async () => {
    const auth = authFor(t.db, () => "unused@example.com");
    const ctx = await auth.$context;
    const email = `direct-${randomUUID().slice(0, 8)}@example.com`;
    await assert.rejects(ctx.internalAdapter.createUser({ email, name: "Direct", emailVerified: true }, { method: "oauth", oauth: { providerId: "google" } }), /sign-up/i);
    assert.deepEqual(await usersNamed(email), []);
  });
});
