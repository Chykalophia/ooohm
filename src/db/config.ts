import "server-only";
/**
 * Which database OOOhm talks to, decided from the environment in one place.
 *
 * - **Postgres** (`DATABASE_URL=postgres://...`): any Postgres 15 or later: a server of
 *   your own, the compose `db` service, Neon, Supabase, RDS. `sslmode` and the other
 *   query parameters in the URL are honoured by the driver.
 * - **Embedded** (`OOOHM_DB=embedded`, or `DATABASE_URL=pglite:<dir>`): PGlite, Postgres
 *   compiled to WebAssembly, storing its files in a directory. No database server, one
 *   process only.
 *
 * Pure: it reads the record it is given, so it can be tested and reused by scripts that
 * do not load the app's environment.
 */

export type DatabaseConfig = PostgresConfig | EmbeddedConfig;

export interface PostgresConfig {
  kind: "postgres";
  /**
   * What the app, the worker and the jobs connect with (pooled, when the host offers a pooler):
   * `APP_DATABASE_URL` when set, else `DATABASE_URL`.
   */
  url: string;
  /**
   * The connection migrations run over, which may create and alter tables: the owner's
   * `DATABASE_ADMIN_URL` when set, else `DATABASE_URL_UNPOOLED`, else `DATABASE_URL`. DDL and the
   * migrator's session state need a real session, not a transaction pooler.
   */
  migrationUrl: string;
  /**
   * Whether `DATABASE_ADMIN_URL` or `APP_DATABASE_URL` is set, so the owner role (DDL) and the
   * app role (data only) are different logins. False means one role does both (ADR-0006).
   */
  separateOwner: boolean;
  /**
   * `DATABASE_ERASURE_URL`: a login that may change `audit_log` rows, used only to erase a
   * person's data. When unset, erasure uses `url` and the app role keeps that right.
   */
  erasureUrl: string | undefined;
  /** `prepare` for the erasure login, which may go through a pooler when `url` does not (or the reverse). */
  erasurePrepare: boolean;
  /**
   * `DATABASE_RLS=on`: row-level security is turned on in this database (`pnpm db:rls on`), so
   * every read runs in a short transaction that names its company (`withCompany`). Off (the
   * default), reads run as plain queries, as before. Set it before turning RLS on, never after.
   */
  rowLevelSecurity: boolean;
  /**
   * Whether the driver may use named prepared statements. False behind a transaction
   * pooler (PgBouncer in transaction mode, Supavisor on 6543, Neon's `-pooler` host),
   * which hands each transaction a different server connection.
   */
  prepare: boolean;
  /** Most connections this process opens. Small on serverless hosts, where every instance has its own pool. */
  max: number;
  /** Seconds before an idle connection is closed; set on serverless hosts so frozen instances let go. */
  idleTimeout: number | undefined;
}

export interface EmbeddedConfig {
  kind: "embedded";
  /** The directory PGlite keeps its files in, or `memory` for a throwaway in-memory database (tests). */
  dataDir: string;
}

/** Where embedded mode keeps its data unless told otherwise. */
export const DEFAULT_EMBEDDED_DIR = "./data/pglite";

/** The `DATABASE_URL` scheme that selects embedded mode: `pglite:./data/ooohm`, or `pglite:memory`. */
export const PGLITE_SCHEME = "pglite:";

const POOL_MAX = 10;
const SERVERLESS_POOL_MAX = 3;
const SERVERLESS_IDLE_SECONDS = 20;

type Env = Record<string, string | undefined>;

function value(env: Env, key: string): string | undefined {
  const v = env[key]?.trim();
  return v ? v : undefined;
}

/** Whether this process runs on a serverless host (Vercel sets `VERCEL=1`). */
export function isServerless(env: Env): boolean {
  return value(env, "VERCEL") !== undefined || value(env, "DATABASE_SERVERLESS") === "true";
}

/**
 * Whether `url` goes through a transaction pooler, where prepared statements break:
 * `DATABASE_POOLER=transaction` says so explicitly (`session` or `none` says it does
 * not); otherwise a Neon `-pooler` host or Supabase's pooler port 6543.
 */
export function usesTransactionPooler(url: string, pooler?: string): boolean {
  if (pooler === "transaction") return true;
  if (pooler === "session" || pooler === "none") return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.hostname.split(".")[0]!.endsWith("-pooler")) return true;
  return parsed.port === "6543";
}

/**
 * Reads the database settings: `OOOHM_DB`, `DATABASE_URL`, `APP_DATABASE_URL`, `DATABASE_URL_UNPOOLED`,
 * `DATABASE_ADMIN_URL`, `DATABASE_ERASURE_URL`, `DATABASE_POOLER`, `DATABASE_POOL_MAX`, `DATABASE_SERVERLESS`, `VERCEL`,
 * `DATABASE_RLS` and `OOOHM_DATA_DIR`.
 *
 * `APP_DATABASE_URL`, when set, is the app's own login and `DATABASE_URL` is then the owner's: for
 * a host whose database integration owns `DATABASE_URL` (Neon on Vercel), so the app can log in as
 * `ooohm_app` while migrations keep the owner (docs/hosting.md#database-roles). It counts as a
 * separate owner, like `DATABASE_ADMIN_URL`.
 *
 * @throws Error with a readable message when nothing usable is configured.
 */
export function resolveDatabaseConfig(env: Env): DatabaseConfig {
  const url = value(env, "DATABASE_URL");
  const mode = value(env, "OOOHM_DB");
  if (mode !== undefined && mode !== "embedded" && mode !== "postgres") {
    throw new Error(`OOOHM_DB must be "embedded" or "postgres" (got "${mode}").`);
  }
  // OOOHM_DB=embedded wins over a postgres:// DATABASE_URL left in .env: the switch is the
  // deliberate choice (`pnpm start:embedded` sets it).
  if (mode === "embedded" || (mode === undefined && url?.startsWith(PGLITE_SCHEME))) {
    const fromUrl = url?.startsWith(PGLITE_SCHEME) ? url.slice(PGLITE_SCHEME.length).replace(/^\/\//, "") : "";
    return { kind: "embedded", dataDir: fromUrl || value(env, "OOOHM_DATA_DIR") || DEFAULT_EMBEDDED_DIR };
  }
  if (url?.startsWith(PGLITE_SCHEME)) throw new Error("OOOHM_DB=postgres needs a postgres:// DATABASE_URL, not pglite:.");
  if (!url) throw new Error("DATABASE_URL is not set. Set it to a Postgres URL, or set OOOHM_DB=embedded to run without a database server.");
  if (!/^postgres(ql)?:\/\//.test(url)) throw new Error("DATABASE_URL must start with postgres:// or postgresql:// (or pglite: for embedded mode).");

  const appUrl = value(env, "APP_DATABASE_URL");
  if (appUrl !== undefined && !/^postgres(ql)?:\/\//.test(appUrl)) throw new Error("APP_DATABASE_URL must start with postgres:// or postgresql://.");
  const ownerUrl = url;
  const requestUrl = appUrl ?? url;

  const serverless = isServerless(env);
  const maxRaw = value(env, "DATABASE_POOL_MAX");
  const max = maxRaw === undefined ? (serverless ? SERVERLESS_POOL_MAX : POOL_MAX) : Number(maxRaw);
  if (!Number.isInteger(max) || max < 1 || max > 100) throw new Error("DATABASE_POOL_MAX must be a whole number from 1 to 100.");
  const pooler = value(env, "DATABASE_POOLER");
  if (pooler !== undefined && !["transaction", "session", "none"].includes(pooler)) {
    throw new Error(`DATABASE_POOLER must be "transaction", "session" or "none" (got "${pooler}").`);
  }
  const rls = value(env, "DATABASE_RLS");
  if (rls !== undefined && rls !== "on" && rls !== "off") throw new Error(`DATABASE_RLS must be "on" or "off" (got "${rls}").`);
  return {
    kind: "postgres",
    url: requestUrl,
    migrationUrl: value(env, "DATABASE_ADMIN_URL") ?? value(env, "DATABASE_URL_UNPOOLED") ?? ownerUrl,
    separateOwner: value(env, "DATABASE_ADMIN_URL") !== undefined || appUrl !== undefined,
    erasureUrl: value(env, "DATABASE_ERASURE_URL"),
    // DATABASE_POOLER describes the app's URL. A separate erasure URL is judged by its own host and
    // port, except that an explicit "transaction" (prepared statements off) is the safe default for both.
    erasurePrepare:
      value(env, "DATABASE_ERASURE_URL") === undefined
        ? !usesTransactionPooler(requestUrl, pooler)
        : !usesTransactionPooler(value(env, "DATABASE_ERASURE_URL")!, pooler === "transaction" ? pooler : undefined),
    rowLevelSecurity: rls === "on",
    prepare: !usesTransactionPooler(requestUrl, pooler),
    max,
    idleTimeout: serverless ? SERVERLESS_IDLE_SECONDS : undefined,
  };
}

/**
 * Whether reads must name their company (`ServiceContext.tenantIsolation`): row-level security
 * is on in a Postgres database. Every context, the app's and each script's, takes it from here,
 * so a process cannot miss `DATABASE_RLS=on` and read nothing.
 */
export function tenantIsolation(config: DatabaseConfig): boolean {
  return config.kind === "postgres" && config.rowLevelSecurity;
}
