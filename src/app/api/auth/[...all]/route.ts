import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/lib/auth";
import { withClientAddress } from "@/lib/client-address";
import { env } from "@/lib/env";

// Better Auth keys its sign-in limits on the address TRUSTED_PROXY_HOPS trusts, never on
// a client-written X-Forwarded-For (`authIpAddress` in src/lib/auth-policy.ts).
export const { GET, POST } = toNextJsHandler((request: Request) => auth.handler(withClientAddress(request, env.TRUSTED_PROXY_HOPS)));
