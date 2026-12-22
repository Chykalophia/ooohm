/**
 * Turns row-level security on or off for the tables the tenant policies protect (migration 0032,
 * fail-closed: a transaction sees only the company it names, or nothing; ADR-0004). Run it as the
 * owner: it connects over DATABASE_ADMIN_URL (else the migration URL).
 *
 *   pnpm db:rls on       enable on every protected table, then check the running app agrees
 *   pnpm db:rls off      disable again (the policies stay)
 *   pnpm db:rls status   say which tables have it on, and whether it binds the app's login
 *
 * `on` also FORCEs it, so the table owner is bound too (unless it is a superuser or BYPASSRLS,
 * which nothing binds): on a single-login deployment (no DATABASE_ADMIN_URL) the app runs as the
 * owner, and without FORCE the policies would not apply to it at all. Superusers and BYPASSRLS roles are always exempt, so `on` refuses when the app's
 * login is one; embedded PGlite has one superuser, so this is a no-op there.
 *
 * Once on, every plain read the app makes without naming a company comes back empty. The app
 * names its company only when it runs with DATABASE_RLS=on, which this process cannot see for a
 * deployed app (on Vercel, env vars bind at deploy time). So `on` asks the app itself: it calls
 * `${BETTER_AUTH_URL}/api/health`, which answers 503 while RLS is on and the app is unscoped, and
 * switches RLS straight back off unless the app answers ok. `--no-verify` skips that, for an app
 * that is not running yet.
 * Migrations are DDL and unaffected; seed and import name their company or a cross-company reason.
 */
import { resolveDatabaseConfig } from "../src/db/config";
import { connectPostgres } from "../src/db/connect";
import { type LoginAttributes, RLS_TABLES, rlsBypassProblem } from "../src/db/tenant-scope";
import { nonEmptyEnv } from "../src/lib/integration-env";

const args = process.argv.slice(2);
const mode = args[0];
const verify = !args.includes("--no-verify");
if ((mode !== "on" && mode !== "off" && mode !== "status") || args.slice(1).some((a) => a !== "--no-verify")) {
  console.error("Usage: rls.mts on [--no-verify] | off | status");
  process.exit(2);
}
const env = nonEmptyEnv(process.env);
const resolved = resolveDatabaseConfig(env);
if (resolved.kind !== "postgres") {
  console.log("Embedded PGlite runs as one superuser, which row-level security does not bind. Nothing to do.");
  process.exit(0);
}
const config = resolved;
if (mode === "on" && !config.rowLevelSecurity) {
  console.error(
    "Set DATABASE_RLS=on for the app first (and redeploy), then run this again. With row-level security on, " +
      "a read that names no company sees nothing; DATABASE_RLS=on makes every read name its company.",
  );
  process.exit(1);
}
const appUrl = env.BETTER_AUTH_URL;
if (mode === "on" && verify && appUrl === undefined) {
  console.error("Set BETTER_AUTH_URL to the running app's address so this can check it reads with DATABASE_RLS=on, or pass --no-verify.");
  process.exit(1);
}

/** The app's own login (APP_DATABASE_URL, else DATABASE_URL), which is what row-level security has to bind. */
async function appLogin(): Promise<LoginAttributes> {
  const app = connectPostgres(config, { max: 1 });
  try {
    const [row] = await app.client<LoginAttributes[]>`
      select current_user as name, rolsuper, rolbypassrls from pg_roles where rolname = current_user`;
    if (!row) throw new Error("Could not read the app login's attributes from pg_roles.");
    return row;
  } finally {
    await app.close();
  }
}

/** Whether the running app answers its health check with ok (it does not while it reads unscoped under RLS). */
async function appIsHealthy(base: string): Promise<{ ok: boolean; detail: string }> {
  const url = new URL("/api/health", base).toString();
  let detail = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { "cache-control": "no-cache" } });
      if (res.ok) return { ok: true, detail: `${url} answered ${res.status}` };
      detail = `${url} answered ${res.status}`;
    } catch (err) {
      detail = `${url} could not be reached (${err instanceof Error ? err.message : String(err)})`;
    }
    if (attempt < 3) await new Promise((r) => setTimeout(r, 2_000));
  }
  return { ok: false, detail };
}

const bypass = mode === "off" ? null : rlsBypassProblem(await appLogin());
if (mode === "on" && bypass) {
  console.error(bypass);
  process.exit(1);
}

const handle = connectPostgres({ ...config, prepare: true }, { url: config.migrationUrl, max: 1 });
try {
  const sql = handle.client;
  const alter = async (on: boolean) => {
    const change = on ? "ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY" : "DISABLE ROW LEVEL SECURITY, NO FORCE ROW LEVEL SECURITY";
    // One transaction, so the tables change together; a short lock wait, so a busy table fails
    // this command instead of queueing every request behind its ACCESS EXCLUSIVE lock.
    await sql.begin(async (tx) => {
      await tx`set local lock_timeout = '5s'`;
      for (const table of RLS_TABLES) await tx.unsafe(`ALTER TABLE ${table} ${change}`);
    });
  };
  if (mode !== "status") await alter(mode === "on");
  if (mode === "on" && verify) {
    const health = await appIsHealthy(appUrl!);
    if (!health.ok) {
      try {
        await alter(false);
      } catch (err) {
        console.error(
          `Row-level security is STILL ON: the app did not answer its health check with ok (${health.detail}), and switching ` +
            `it back off failed (${err instanceof Error ? err.message : String(err)}). The app's pages may come up empty ` +
            "until you run `pnpm db:rls off` again (it retries the same change).",
        );
        process.exit(1);
      }
      console.error(
        `Switched row-level security back off: the app did not answer its health check with ok (${health.detail}). ` +
          "Most likely it is not running with DATABASE_RLS=on yet: set it for the app and the worker, redeploy, and run this again.",
      );
      process.exit(1);
    }
    console.log(
      `The app answers its health check with row-level security on (${health.detail}). This checks the web app only: ` +
        "the worker logs row_level_security_on_but_app_unscoped every few minutes if it lacks DATABASE_RLS=on.",
    );
  }
  const rows = await sql<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }[]>`
    select relname, relrowsecurity, relforcerowsecurity from pg_class where relname in ${sql(RLS_TABLES as unknown as string[])} and relkind = 'r' order by relname`;
  if (mode === "off") console.log("Row-level security is off. DATABASE_RLS=on can stay set or be removed; reads work either way.");
  for (const r of rows) console.log(`${r.relname}: row-level security ${r.relrowsecurity ? (r.relforcerowsecurity ? "on (forced)" : "on (not forced)") : "off"}`);
  if (mode === "status" && bypass && rows.some((r) => r.relrowsecurity)) console.warn(`Warning: ${bypass}`);
} finally {
  await handle.close();
}
