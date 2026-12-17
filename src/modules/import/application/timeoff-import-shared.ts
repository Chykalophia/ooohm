import "server-only";
/**
 * What the TimeOff importer's parts share: its input and report types, and the audit
 * helpers every part uses. See `timeoff-import.ts` for the import's rules.
 */
import type { Transaction } from "@/db/types";
import { byUser, CHANGE_PROCESSES, type UserChangeSource } from "@/domain/change-source";
import { DomainError } from "@/domain/errors";
import { normalizeEmail } from "@/modules/people/domain";
import type { TimeOffYearBalance } from "@/modules/import/domain/timeoff-balance";
import type { ImportIssue } from "@/modules/import/domain/timeoff-mapping";
import type { TimeOffSnapshot } from "@/modules/import/domain/timeoff-source";
import type { AuditEntry } from "@/modules/audit/read-model";
import type { CompanyRow, LeaveTypeRow } from "@/modules/organisation/read-model";
import { type ExistingAccount, findAccountsByEmail } from "@/modules/import/infrastructure/drizzle-imports.repository";

/** `audit_log.after.source` and `import_runs.source` of this importer. */
export const TIMEOFF_IMPORT_SOURCE = "timeoff";
const AUDIT_SOURCE = "import:timeoff";

export interface TimeOffImportInput {
  snapshot: TimeOffSnapshot;
  /** The source file: its SHA-256 (hex) and base name. */
  source: { sha256: string; fileName: string };
  /** An existing company, or a name for a new one. */
  target: { companyId: string } | { createCompany: string };
  /**
   * Email of the admin running the import (the CLI's `--actor`). Every change is
   * recorded as theirs, via `timeoff_import`. Must be an active admin of the target
   * company once people are imported; otherwise the import is refused.
   */
  actorEmail: string;
  /** The TimeOff company to read, when the file holds several. */
  timeoffCompanyId?: number;
  /** See {@link ImportPlanOptions.poolTypeName}. */
  poolType?: string;
  mergePoolTypes?: boolean;
  /** Commit. Without it the whole import runs and rolls back (a dry run). */
  apply?: boolean;
  /** Import into a company that already has leave requests or non-admin members. */
  force?: boolean;
  /** Commit even when a current-year balance differs from TimeOff's. */
  acceptMismatch?: boolean;
}

/** One person's balance in one year, on both sides. */
export interface ReconciliationRow {
  email: string;
  name: string;
  year: number;
  /** TimeOff's remaining (total − approved days). */
  timeoff: number;
  /**
   * OOOhm's remaining on the same footing: total − approved days, i.e. the balance the
   * dashboard shows plus pending days and days already carried into the next year (both
   * of which OOOhm subtracts and TimeOff does not). `null` when OOOhm tracks no
   * allowance for that year.
   */
  ooohm: number | null;
  /** ooohm − timeoff; `null` when OOOhm has nothing to compare. */
  diff: number | null;
  /** OOOhm's pending days in the year (TimeOff's "new" leave), shown apart on both sides. */
  pending: number;
  /** TimeOff's figure, part by part. */
  detail: TimeOffYearBalance;
}

export interface ReconciliationMismatch extends ReconciliationRow {
  /** Why the two differ, as far as the importer can tell. */
  reasons: string[];
}

export interface ImportCounts {
  people: { created: number; updated: number; active: number; inactive: number };
  departments: { created: number; reused: number };
  leaveTypes: { created: number; updated: number; archived: number };
  holidays: { created: number; alreadyThere: number };
  allowances: number;
  leaveRequests: { total: number; pending: number; approved: number; rejected: number; cancelled: number };
  skipped: { users: number; leaves: number };
}

export interface TimeOffImportReport {
  /**
   * `dry_run`: nothing was written. `applied`: committed. `rolled_back`: `apply` was asked
   * for but a current-year balance differs, so nothing was written.
   */
  outcome: "dry_run" | "applied" | "rolled_back";
  source: { sha256: string; fileName: string };
  company: { id: string; name: string; created: boolean; timezone: string; workingDays: number[] };
  /** The admin who ran it (`--actor`), whom every change is attributed to. */
  actor: { userId: string; email: string };
  importRunId: string | null;
  poolLeaveType: { code: string; name: string; mergedFrom: string[] } | null;
  counts: ImportCounts;
  reconciliation: {
    currentYear: number;
    rows: ReconciliationRow[];
    mismatches: ReconciliationMismatch[];
    /** Mismatches in the current year: these block `apply`. */
    currentYearMismatches: number;
  };
  warnings: ImportIssue[];
  conflicts: ImportIssue[];
}

export function refuse(message: string): never {
  throw new DomainError("import_refused", message);
}

export function entry(
  companyId: string,
  action: string,
  entityType: string,
  entityId: string,
  subjectUserId: string | null,
  before: unknown,
  after: object,
): AuditEntry {
  return { companyId, action, entityType, entityId, subjectUserId, before, after: { ...after, source: AUDIT_SOURCE } };
}

/** `actorEmail` as stored, or a refusal that says which flag was wrong. */
export function actorEmailOf(raw: string): string {
  try {
    return normalizeEmail(raw);
  } catch {
    throw new DomainError("invalid_input", `--actor "${raw}" isn't an email address. Name the admin who is running the import.`);
  }
}

/**
 * The import's source: the admin named by `actorEmail`, through the import. Read after
 * people are imported, so it sees roles and accounts as the import leaves them.
 *
 * @throws DomainError `import_refused` unless that email is an active admin of `company`.
 */
export async function importActorSource(tx: Transaction, company: CompanyRow, actorEmail: string): Promise<UserChangeSource> {
  const email = actorEmailOf(actorEmail);
  const [account] = await findAccountsByEmail(tx, [email]);
  if (!account || account.companyId !== company.id) {
    refuse(
      `--actor ${email} is not a member of company "${company.name}", nor one of the people this import brings in. ` +
        `Name an active admin of that company: the person running the import.`,
    );
  }
  if (account.role !== "admin" || !account.isActive) {
    refuse(`--actor ${email} is not an active admin of company "${company.name}". Only an active admin may run an import.`);
  }
  return byUser(account.id, CHANGE_PROCESSES.timeoffImport);
}

export function leaveTypeSnapshot(t: LeaveTypeRow) {
  return {
    code: t.code,
    name: t.name,
    color: t.color,
    countsAgainstAllowance: t.countsAgainstAllowance,
    defaultAllowanceDays: t.defaultAllowanceDays,
    carryoverEnabled: t.carryoverEnabled,
    carryoverMaxDays: t.carryoverMaxDays,
    sortOrder: t.sortOrder,
    archived: t.archivedAt !== null,
  };
}

export function accountSnapshot(a: ExistingAccount) {
  return { name: a.name, role: a.role, departmentId: a.departmentId, managerId: a.managerId, canSelfApprove: a.canSelfApprove, isActive: a.isActive };
}

export type AllowanceSnapshotInput = { userId: string; leaveTypeId: string; year: number; days: number; carriedOverDays: number; adjustmentDays: number };

export function allowanceSnapshot(r: AllowanceSnapshotInput) {
  return { userId: r.userId, leaveTypeId: r.leaveTypeId, year: r.year, days: r.days, carriedOverDays: r.carriedOverDays, adjustmentDays: r.adjustmentDays };
}
