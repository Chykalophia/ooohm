import { startIntervalRunner, requestTick } from "@/app/_lib/background";
import { databaseKind, openAppDatabase } from "@/db";
import { env } from "@/lib/env";
import { log } from "@/lib/log";
import { setBackgroundWake } from "@/server/runtime";

/**
 * Process start-up for the Node.js server (called from `instrumentation.ts`):
 *
 * 1. embedded mode: opens the data directory (refusing if another process holds it) and
 *    applies pending migrations, before the first request;
 * 2. `inline` background mode: registers the after-change tick (`ctx.wake`);
 * 3. embedded mode: starts the interval runner, since no worker may run beside it.
 */
export async function startBackground(): Promise<void> {
  await openAppDatabase();
  if (env.background === "inline") setBackgroundWake(requestTick);
  if (databaseKind === "embedded") startIntervalRunner();
  log.info({ database: databaseKind, background: env.background }, "server_started");
  if (process.env.NODE_ENV === "production" && env.TRUSTED_PROXY_HOPS === 0) {
    // Not an error (a trial or a private network), but per-client limits need a proxy.
    log.warn(
      {
        trustedProxyHops: 0,
        hint: "per-client rate limits are shared, and Better Auth's sign-in limits are off; set TRUSTED_PROXY_HOPS to the number of proxies in front of the app",
      },
      "no_trusted_proxy",
    );
  }
}
