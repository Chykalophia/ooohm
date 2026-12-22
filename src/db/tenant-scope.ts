import "server-only";
import { sql } from "drizzle-orm";
import type { Transaction } from "@/db/types";

/**
 * Why a transaction may read or write more than one company's rows. Row-level security
 * (ADR-0004, migration 0032) is fail-closed: a transaction sees only the rows of the company it
 * names, and a transaction that names none sees nothing, unless it declares one of these
 * reasons. Each reason is a deliberate, reviewed exception: add one here, never inline.
 */
export const CROSS_COMPANY = {
  /** The first install (or `pnpm db:seed`) creates the first company. */
  install: "install",
  /** An import that creates its own company. */
  import: "import",
  /** The background tick: outbox dispatch and webhook and adapter delivery run over every company's queue. */
  background: "background",
  /** Looking up an API key by its hash, before any company is known. */
  credentialLookup: "credential_lookup",
  /**
   * Migrations, for the whole migrate session: with the policies forced the owner is bound too, and a
   * data migration must see every company's rows.
   */
  migration: "migration",
} as const;

export type CrossCompanyReason = (typeof CROSS_COMPANY)[keyof typeof CROSS_COMPANY];

/**
 * The tables the tenant policies protect (migration 0032), which `pnpm db:rls on` switches
 * row-level security on for.
 */
export const RLS_TABLES = ["leave_requests", "leave_request_days", "allowances", "audit_log", "api_keys", "webhook_endpoints"] as const;

/** A login's attributes that decide whether row-level security binds it (`pg_roles`). */
export interface LoginAttributes {
  name: string;
  rolsuper: boolean;
  rolbypassrls: boolean;
}

/**
 * Why row-level security would not bind `login` (the app's login: APP_DATABASE_URL, else DATABASE_URL), or null when it
 * would. A superuser or a BYPASSRLS role skips every policy, even forced ones, so turning RLS
 * on for such a login protects nothing while `pnpm db:rls status` says it is on.
 */
export function rlsBypassProblem(login: LoginAttributes): string | null {
  const why = login.rolsuper ? "is a superuser" : login.rolbypassrls ? "has BYPASSRLS" : null;
  if (why === null) return null;
  return (
    `The app's login (${login.name}, from APP_DATABASE_URL or DATABASE_URL) ${why}, so row-level security would not bind it: ` +
    "every policy is skipped and the app still sees every company. Point the app's URL at a role without either " +
    "(deploy/db/roles.sql creates ooohm_app; docs/hosting.md#database-roles)."
  );
}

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
  // Both settings every time, so a company scope set after a cross-company one is really narrower.
  // Lowercase: the policies compare `company_id::text`, which Postgres always prints in lowercase.
  const companyId = typeof scope === "string" ? scope.toLowerCase() : "";
  const reason = typeof scope === "string" ? "" : scope.crossCompany;
  await tx.execute(sql`select set_config('app.company_id', ${companyId}, true), set_config('app.cross_company', ${reason}, true)`);
}
