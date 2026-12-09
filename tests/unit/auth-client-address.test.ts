import assert from "node:assert/strict";
import { test } from "node:test";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { authIpAddress } from "@/lib/auth-policy";
import { CLIENT_ADDRESS_HEADER, withClientAddress } from "@/lib/client-address";

const BASE = "http://localhost:3000";

const request = (headers: Record<string, string>, init: RequestInit = {}) =>
  new Request(`${BASE}/api/auth/sign-in/social`, { method: "POST", ...init, headers });

test("Better Auth gets the address TRUSTED_PROXY_HOPS names, never one the client wrote", () => {
  const behindOne = withClientAddress(request({ "x-forwarded-for": "1.2.3.4, 198.51.100.7" }), 1);
  assert.equal(behindOne.headers.get(CLIENT_ADDRESS_HEADER), "198.51.100.7", "the entry the trusted proxy wrote");
  assert.equal(
    withClientAddress(request({ "x-forwarded-for": "1.2.3.4, 198.51.100.7, 10.0.0.2" }), 2).headers.get(CLIENT_ADDRESS_HEADER),
    "198.51.100.7",
  );

  // No trusted proxy: whatever the client sends, Better Auth is given no address at all.
  for (const headers of [
    { "x-forwarded-for": "198.51.100.7" } as Record<string, string>,
    { "x-forwarded-for": "1.2.3.4, 198.51.100.7" },
    { [CLIENT_ADDRESS_HEADER]: "198.51.100.7" },
    { [CLIENT_ADDRESS_HEADER]: "198.51.100.7", "x-forwarded-for": "198.51.100.8" },
  ]) {
    assert.equal(withClientAddress(request(headers), 0).headers.get(CLIENT_ADDRESS_HEADER), null, JSON.stringify(headers));
  }

  // The header is the app's: a value the client sent is replaced, or dropped when there is none to give.
  assert.equal(
    withClientAddress(request({ [CLIENT_ADDRESS_HEADER]: "6.6.6.6", "x-forwarded-for": "6.6.6.6, 203.0.113.9" }), 1).headers.get(
      CLIENT_ADDRESS_HEADER,
    ),
    "203.0.113.9",
  );
  assert.equal(withClientAddress(request({ [CLIENT_ADDRESS_HEADER]: "6.6.6.6" }), 1).headers.get(CLIENT_ADDRESS_HEADER), null);
  assert.equal(withClientAddress(request({ [CLIENT_ADDRESS_HEADER]: "6.6.6.6", "x-forwarded-for": "junk" }), 1).headers.get(CLIENT_ADDRESS_HEADER), null);
});

test("the rewritten request keeps its method, URL, other headers and body", async () => {
  const original = request({ "content-type": "application/json", cookie: "a=b", "x-forwarded-for": "203.0.113.9" }, { body: '{"provider":"google"}' });
  const rewritten = withClientAddress(original, 1);
  assert.equal(rewritten.method, "POST");
  assert.equal(rewritten.url, `${BASE}/api/auth/sign-in/social`);
  assert.equal(rewritten.headers.get("cookie"), "a=b");
  assert.equal(rewritten.headers.get("x-forwarded-for"), "203.0.113.9", "left as is; Better Auth no longer reads it");
  assert.equal(await rewritten.text(), '{"provider":"google"}');
});

/**
 * A Better Auth instance with the app's IP settings and its limiter on (it is on only in
 * production by default), driven the way the route handler drives it.
 */
function limitedAuth() {
  const auth = betterAuth({
    baseURL: BASE,
    secret: "test-secret-that-is-long-enough-for-better-auth",
    database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
    advanced: { ipAddress: authIpAddress },
    rateLimit: { enabled: true, storage: "memory" },
    logger: { disabled: true },
  });
  return (xff: string, hops: number) =>
    auth.handler(withClientAddress(new Request(`${BASE}/api/auth/sign-in/email`, { method: "POST", headers: { "x-forwarded-for": xff } }), hops));
}

test("a client cannot dodge Better Auth's sign-in limit by rotating X-Forwarded-For behind a trusted proxy", async () => {
  const send = limitedAuth();
  // Better Auth allows 3 sign-in attempts per 10 seconds per client.
  const statuses = [];
  for (let i = 1; i <= 4; i++) statuses.push((await send(`10.9.9.${i}, 198.51.100.7`, 1)).status);
  assert.notEqual(statuses[2], 429);
  assert.equal(statuses[3], 429, `the fourth attempt from one client is refused: ${statuses.join(",")}`);
  // Another real client keeps its own budget, whatever the first one wrote into its header.
  assert.notEqual((await send("198.51.100.7, 203.0.113.9", 1)).status, 429);
});

test("with no trusted proxy, rotating X-Forwarded-For lands every caller in one bucket", async () => {
  const send = limitedAuth();
  const statuses = [];
  for (let i = 1; i <= 4; i++) statuses.push((await send(`198.51.100.${i}`, 0)).status);
  assert.equal(statuses[3], 429, `self-chosen addresses do not each get a fresh budget: ${statuses.join(",")}`);
});
