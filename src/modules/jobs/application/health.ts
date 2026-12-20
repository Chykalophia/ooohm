import "server-only";
import { log } from "@/lib/log";
import type { ServiceContext } from "@/server/context";
import { ping, rowLevelSecurityEnabled } from "@/modules/jobs/infrastructure/drizzle-health.repository";

/** True when the database answers a trivial query. Never throws; a failure is logged. */
export async function isDatabaseReachable(ctx: Pick<ServiceContext, "db">): Promise<boolean> {
  try {
    await ping(ctx.db);
    return true;
  } catch (err) {
    log.warn({ err }, "health_database_unreachable");
    return false;
  }
}

/**
 * True when row-level security is on in the database but this process does not name a company
 * on its reads (`DATABASE_RLS` is not `on` here): every plain read of a protected table then
 * comes back empty, so people see no requests, approvals or bookings while writes still work.
 * That happens when `pnpm db:rls on` runs before the app is redeployed with `DATABASE_RLS=on`.
 * The health route answers 503 for it, which `pnpm db:rls on` checks for, and the worker logs it.
 * True also when the check itself fails (fail closed). Never throws.
 */
export async function isTenantScopeMissing(ctx: Pick<ServiceContext, "db" | "tenantIsolation">): Promise<boolean> {
  if (ctx.tenantIsolation) return false;
  try {
    if (!(await rowLevelSecurityEnabled(ctx.db))) return false;
  } catch (err) {
    // Fail closed: without the answer, `pnpm db:rls on` must not take this app as ready.
    log.error({ err }, "health_rls_check_failed");
    return true;
  }
  log.error({ fix: "set DATABASE_RLS=on for the app and redeploy, or run pnpm db:rls off" }, "row_level_security_on_but_app_unscoped");
  return true;
}
