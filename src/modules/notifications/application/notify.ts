import "server-only";
import type { Transaction } from "@/db/types";
import type { ServiceContext } from "@/server/context";
import type { Notification } from "@/modules/notifications/application/notifications/catalog";
import { sendAfterCommit } from "@/modules/notifications/application/notifications/send";
import { wroteOutboxEvents } from "@/modules/audit/read-model";
import { scopeTransaction, type TenantScope } from "@/db/tenant-scope";

export type { Notification } from "@/modules/notifications/application/notifications/catalog";

/**
 * The company a transaction acts for, or a named cross-company reason
 * (`crossCompany(CROSS_COMPANY.x)` from `@/db/tenant-scope`). There is no "no company": with
 * row-level security on, a transaction that names none sees nothing.
 */
export type CompanyScope = TenantScope;

/**
 * Runs `work` in a transaction for `scope` and, once it has committed, wakes the background
 * work (`ctx.wake`, through `defer`) if the transaction wrote outbox events. The one
 * transaction entry point for services that record changes, so in `inline` mode every
 * change's webhooks go out right after the response, with no worker. A rolled-back
 * transaction wakes nothing.
 *
 * The transaction records its company in `app.company_id` (transaction-local, so safe
 * behind a pooler). Row-level security, when an owner turns it on (`pnpm db:rls on`,
 * ADR-0004), uses it to refuse rows of another company, whatever the query forgot, and to
 * refuse every row to a transaction that named no scope.
 */
export async function inTransaction<T>(ctx: ServiceContext, scope: CompanyScope, work: (tx: Transaction) => Promise<T>): Promise<T> {
  const { result, wrote } = await transact(ctx, scope, work);
  if (wrote) wakeAfterCommit(ctx);
  return result;
}

async function transact<T>(
  ctx: ServiceContext,
  scope: CompanyScope,
  work: (tx: Transaction) => Promise<T>,
): Promise<{ result: T; wrote: boolean }> {
  let wrote = false;
  const result = await ctx.db.transaction(async (tx) => {
    await scopeTransaction(tx, scope);
    const value = await work(tx);
    wrote = wroteOutboxEvents(tx);
    return value;
  });
  return { result, wrote };
}

function wakeAfterCommit(ctx: ServiceContext): void {
  const wake = ctx.wake;
  if (wake) ctx.defer(wake);
}

/**
 * Runs `work` in a transaction ({@link inTransaction}), then sends the notifications it
 * returned, all about `companyId` (whose accent they take). The only way services send
 * mail: ordering is fixed here, so no service can email about a change that later rolls
 * back. See `src/modules/notifications/application/notifications` for the types and how each is built and sent.
 */
export async function commitThenNotify<T>(
  ctx: ServiceContext,
  companyId: string,
  work: (tx: Transaction) => Promise<{ result: T; notify: readonly Notification[] }>,
): Promise<T> {
  const {
    result: { result, notify },
    wrote,
  } = await transact(ctx, companyId, work);
  // Emails first: a sign-in or decision email should not wait behind a webhook timeout.
  sendAfterCommit(ctx, companyId, notify);
  if (wrote) wakeAfterCommit(ctx);
  return result;
}
