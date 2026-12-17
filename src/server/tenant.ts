import "server-only";
import { scopeTransaction, type TenantScope } from "@/db/tenant-scope";
import type { Database } from "@/db/types";
import type { ServiceContext } from "./context";

/**
 * Runs a read-only use case for `scope` (a company id, or `crossCompany(reason)`).
 *
 * With row-level security on (`ctx.tenantIsolation`), `work` gets a copy of `ctx` whose `db` is
 * a short transaction that names the scope first, since the tenant policies show an unscoped
 * one nothing; everything it passes that context to is scoped too. Off, `work` gets `ctx`
 * itself and runs exactly as before, with no transaction.
 *
 * For reads, and a lone statement that needs no audit row (stamping an API key's last use).
 * Changes go through `inTransaction` / `commitThenNotify`, which always name their scope, and
 * must not run inside this (they would become a savepoint of it).
 */
export function withCompany<T>(ctx: ServiceContext, scope: TenantScope, work: (ctx: ServiceContext) => Promise<T>): Promise<T> {
  if (!ctx.tenantIsolation) return work(ctx);
  return ctx.db.transaction(async (tx) => {
    await scopeTransaction(tx, scope);
    // A transaction runs every query a Database does (and nests `transaction` as a savepoint).
    return work({ ...ctx, db: tx as unknown as Database });
  });
}
