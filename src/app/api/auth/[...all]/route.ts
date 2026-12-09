import { auth } from "@/lib/auth";
import { authRouteHandlers } from "@/lib/auth-policy";
import { env } from "@/lib/env";

export const { GET, POST } = authRouteHandlers((request) => auth.handler(request), env.TRUSTED_PROXY_HOPS);
