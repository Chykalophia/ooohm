import { serviceContext } from "@/server/runtime";
import { isDatabaseReachable, isTenantScopeMissing } from "@/modules/jobs";

const headers = { "Cache-Control": "no-store" };

/**
 * Liveness and readiness for the container healthcheck and uptime monitors: 200 when the
 * database answers and the app reads it the way it is set up, 503 when it does not (including
 * row-level security switched on while this app does not name a company on its reads, so its
 * pages would come up empty; the log says which). Public, so it says nothing more than that.
 */
export async function GET() {
  const ctx = serviceContext();
  if ((await isDatabaseReachable(ctx)) && !(await isTenantScopeMissing(ctx))) return Response.json({ status: "ok" }, { headers });
  return Response.json({ status: "unavailable" }, { status: 503, headers });
}
