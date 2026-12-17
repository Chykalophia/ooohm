import assert from "node:assert/strict";
import { test } from "node:test";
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
 * Next hands route handlers a Proxy around the request whose getters read the target
 * (`next/dist/server/route-modules/app-route/module.js`, `nextRequestHandlers`). The
 * `Request` constructor reads private state straight off its argument, so
 * `new Request(proxy)` throws; this is the shape that took every sign-in down in prod.
 */
const asNextHandsIt = (request: Request): Request =>
  new Proxy(request, { get: (target, prop) => Reflect.get(target, prop, target) });

test("works on the proxied request Next hands a route handler", async () => {
  const proxied = asNextHandsIt(
    request({ "content-type": "application/json", "x-forwarded-for": "203.0.113.9" }, { body: '{"email":"a@b.co"}' }),
  );
  const rewritten = withClientAddress(proxied, 1);
  assert.equal(rewritten.method, "POST");
  assert.equal(rewritten.headers.get(CLIENT_ADDRESS_HEADER), "203.0.113.9");
  assert.equal(await rewritten.text(), '{"email":"a@b.co"}');

  const get = withClientAddress(asNextHandsIt(new Request(`${BASE}/api/auth/passkey/generate-authenticate-options`)), 0);
  assert.equal(get.method, "GET");
  assert.equal(get.body, null);
});

test("the auth route answers a proxied request instead of throwing", async () => {
  const { authRouteHandlers } = await import("@/lib/auth-policy");
  const seen: { method: string; address: string | null; body: string }[] = [];
  const { GET, POST } = authRouteHandlers(async (r) => {
    seen.push({ method: r.method, address: r.headers.get(CLIENT_ADDRESS_HEADER), body: await r.text() });
    return new Response("ok");
  }, 1);

  const post = await POST(asNextHandsIt(request({ "x-forwarded-for": "203.0.113.9" }, { body: '{"email":"a@b.co"}' })));
  const get = await GET(asNextHandsIt(new Request(`${BASE}/api/auth/passkey/generate-authenticate-options`)));
  assert.equal(post.status, 200);
  assert.equal(get.status, 200);
  assert.deepEqual(seen, [
    { method: "POST", address: "203.0.113.9", body: '{"email":"a@b.co"}' },
    { method: "GET", address: null, body: "" },
  ]);
});
