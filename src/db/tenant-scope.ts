import "server-only";
import { sql } from "drizzle-orm";
import type { Transaction } from "@/db/types";

/**
 * Why a transaction may read or write more than one company's rows. Row-level security
 * (ADR-0004, migration 0032) is fail-closed: a transaction sees only the rows of the company it
 * names, and a transaction that names none sees nothing, unless it declares one of these
 * reasons. Each reason is a deliberate, reviewed exception; add one here, never inline, and
 * `tests/integration/rls.test.ts` checks the list against the code that declares them.
 */
export const CROSS_COMPANY = {
  /** The first install creates the first company. */
  install: "install",
  /** An import that creates its own company. */
  import: "import",
  /** The background tick: outbox delivery, retention and the year rollover run over every company. */
  background: "background",
  /** Looking up an API key or a calendar-feed token by its hash, before any company is known. */
  credentialLookup: "credential_lookup",
  /** Sign-in and session reads, which Better Auth runs before any company is known. */
  signIn: "sign_in",
} as const;

export type CrossCompanyReason = (typeof CROSS_COMPANY)[keyof typeof CROSS_COMPANY];

/** Whom a transaction acts for: one company by id, or every company for a named reason. */
export type TenantScope = string | { readonly crossCompany: CrossCompanyReason };

/** The scope of a transaction that spans companies for `reason`. */
export function crossCompany(reason: CrossCompanyReason): TenantScope {
  return { crossCompany: reason };
}

/**
 * Records `scope` for the rest of `tx` only (`set_config(..., true)`, so it is safe behind a
 * transaction pooler and never outlives the transaction). Row-level security reads it.
 */
export async function scopeTransaction(tx: Transaction, scope: TenantScope): Promise<void> {
  if (typeof scope === "string") {
    await tx.execute(sql`select set_config('app.company_id', ${scope}, true)`);
  } else {
    await tx.execute(sql`select set_config('app.cross_company', ${scope.crossCompany}, true)`);
  }
}
