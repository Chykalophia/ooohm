/**
 * Turns row-level security on or off for the tables whose tenant policies migration 0031 created
 * (ADR-0004). Run it as the owner: it connects over DATABASE_ADMIN_URL (else the migration URL).
 *
 *   pnpm db:rls on       enable on every protected table
 *   pnpm db:rls off      disable again (the policies stay)
 *   pnpm db:rls status   say which tables have it on
 *
 * The app's login (ooohm_app) is bound by the policies; the owner is not. Embedded PGlite has one
 * superuser, which is exempt, so this is a no-op there.
 */
import { resolveDatabaseConfig } from "../src/db/config";
import { connectPostgres } from "../src/db/connect";
import { nonEmptyEnv } from "../src/lib/integration-env";

/** The tables migration 0031 protects. */
const TABLES = ["leave_requests", "leave_request_days", "allowances", "audit_log", "api_keys", "webhook_endpoints"] as const;

const mode = process.argv[2];
if (mode !== "on" && mode !== "off" && mode !== "status") {
  console.error("Usage: rls.mts on | off | status");
  process.exit(2);
}
const config = resolveDatabaseConfig(nonEmptyEnv(process.env));
if (config.kind !== "postgres") {
  console.log("Embedded PGlite runs as one superuser, which row-level security does not bind. Nothing to do.");
  process.exit(0);
}
const handle = connectPostgres({ ...config, prepare: true }, { url: config.migrationUrl, max: 1 });
try {
  const sql = handle.client;
  if (mode !== "status") {
    for (const table of TABLES) await sql.unsafe(`ALTER TABLE ${table} ${mode === "on" ? "ENABLE" : "DISABLE"} ROW LEVEL SECURITY`);
  }
  const rows = await sql<{ relname: string; relrowsecurity: boolean }[]>`
    select relname, relrowsecurity from pg_class where relname in ${sql(TABLES as unknown as string[])} and relkind = 'r' order by relname`;
  for (const r of rows) console.log(`${r.relname}: row-level security ${r.relrowsecurity ? "on" : "off"}`);
} finally {
  await handle.close();
}
