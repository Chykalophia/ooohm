import "server-only";
import { sql } from "drizzle-orm";
import { executeRows } from "@/db/rows";
import { RLS_TABLES } from "@/db/tenant-scope";
import type { Executor } from "@/db/types";

/** Round-trips a trivial query. Throws when the database is unreachable. */
export async function ping(ex: Executor): Promise<void> {
  await ex.execute(sql`select 1`);
}

/** Whether row-level security is switched on for any table the tenant policies protect. */
export async function rowLevelSecurityEnabled(ex: Executor): Promise<boolean> {
  const tables = sql.join(
    RLS_TABLES.map((t) => sql`${t}`),
    sql`, `,
  );
  const [row] = await executeRows<{ on: boolean }>(
    ex,
    sql`select exists (select 1 from pg_class where relkind = 'r' and relrowsecurity and relnamespace = 'public'::regnamespace and relname in (${tables})) as on`,
  );
  return row?.on === true;
}
