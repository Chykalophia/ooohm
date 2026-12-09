/**
 * Better Auth's own sign-in limits, run the way production runs them.
 *
 * Better Auth reads NODE_ENV once, when it loads: its limiter is on only in production,
 * and outside production a request with no address counts as 127.0.0.1. So this file sets
 * NODE_ENV first and loads Better Auth afterwards (each test file runs in its own process).
 */
import assert from "node:assert/strict";
import { before, test } from "node:test";

(process.env as Record<string, string | undefined>).NODE_ENV = "production";
delete process.env.TEST;

const BASE = "http://localhost:3000";
type Send = (path: string, xff: string) => Promise<Response>;
let authFor: (hops: number) => Send;

before(async () => {
  const { betterAuth } = await import("better-auth");
  const { memoryAdapter } = await import("better-auth/adapters/memory");
  const { magicLink } = await import("better-auth/plugins");
  const { authIpAddress, authRouteHandlers } = await import("@/lib/auth-policy");

  /** The app's IP settings and magic-link limits, with the limiter at its production default, behind the auth route's handlers. */
  authFor = (hops) => {
    const auth = betterAuth({
      baseURL: BASE,
      secret: "a-production-like-secret-0f9e8d7c6b5a4f3e2d1c0b9a",
      database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
      advanced: { ipAddress: authIpAddress(hops) },
      logger: { disabled: true },
      plugins: [magicLink({ disableSignUp: true, sendMagicLink: async () => {} })],
    });
    // The handlers the auth route exports, built the way it builds them.
    const route = authRouteHandlers((request) => auth.handler(request), hops);
    let n = 0;
    return (path, xff) => {
      const init: RequestInit =
        path === "/sign-in/magic-link" ? { method: "POST", body: JSON.stringify({ email: `person${n++}@example.com` }) } : { method: "GET" };
      const headers = { "content-type": "application/json", origin: BASE, "x-forwarded-for": xff };
      const request = new Request(`${BASE}/api/auth${path}`, { ...init, headers });
      return init.method === "POST" ? route.POST(request) : route.GET(request);
    };
  };
});

const statuses = async (send: Send, path: string, xffs: string[]) => {
  const out = [];
  for (const xff of xffs) out.push((await send(path, xff)).status);
  return out;
};
const times = (count: number, xff: (i: number) => string) => Array.from({ length: count }, (_, i) => xff(i + 1));

test("with no trusted proxy, nobody can use up the company's sign-in budget", async () => {
  // Before: one bucket for every caller, so the sixth magic-link request in a minute,
  // from anyone, was refused, and a stranger hitting /magic-link/verify blocked everyone.
  const send = authFor(0);
  const verify = await statuses(send, "/magic-link/verify?token=x", times(12, (i) => `198.51.100.${i}`));
  assert.ok(!verify.includes(429), `verify: ${verify.join(",")}`);
  const requests = await statuses(send, "/sign-in/magic-link", times(12, (i) => `198.51.100.${i}`));
  assert.ok(!requests.includes(429), `colleagues signing in at once: ${requests.join(",")}`);
  const sameHeader = await statuses(send, "/sign-in/magic-link", times(8, () => "203.0.113.9"));
  assert.ok(!sameHeader.includes(429), `an address a client names is no key either: ${sameHeader.join(",")}`);
});

test("behind a trusted proxy, each client has its own budget and cannot rotate its way out", async () => {
  const send = authFor(1);
  // The magic-link plugin allows 5 a minute per client; the first entry is the client's to write.
  const one = await statuses(send, "/sign-in/magic-link", times(6, (i) => `10.9.9.${i}, 198.51.100.7`));
  assert.deepEqual(
    one.map((s) => s === 429),
    [false, false, false, false, false, true],
    one.join(","),
  );
  const other = await statuses(send, "/sign-in/magic-link", times(5, () => "198.51.100.7, 203.0.113.9"));
  assert.ok(!other.includes(429), `another client is not affected: ${other.join(",")}`);
});
