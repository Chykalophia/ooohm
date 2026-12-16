import "server-only";
/**
 * The one-time TimeOff.Management import: writes an {@link ImportPlan} into one company,
 * proves every balance against TimeOff's, and commits only when they match.
 *
 * Everything runs in **one transaction**. A dry run (the default) does all of it,
 * including the reconciliation through the real balance code, then rolls back, so
 * what a dry run reports is exactly what `--apply` would commit. `--apply` commits
 * only when every person's balance for the current year equals TimeOff's (or the
 * caller passes `acceptMismatch`); otherwise it rolls back too.
 *
 * Safety rules:
 *
 * - **Once per file, once per company.** An applied import records an `import_runs`
 *   row keyed by the file's SHA-256 (unique). The same file is refused afterwards, and
 *   so is any TimeOff import into a company that already has one, `force` or not: a
 *   new export has a new hash, and importing it would insert every leave again.
 * - **Into an empty company.** A company that already has leave requests, or members
 *   other than active admins (the seed's), is refused unless `force`.
 * - **Invite-only stays intact.** People are created as rows only: no session, account
 *   link, verification token or email. Active people sign in later through the normal
 *   magic link; inactive ones cannot. An email that belongs to another company is left
 *   out and reported. The import must leave the company with an active admin.
 * - **Approvals follow OOOhm's rule.** Imported pending requests are routed as OOOhm
 *   would route them now (the requester's manager, else their department's manager, else an admin), not to TimeOff's
 *   stored approver, which stays in the audit row; decided requests keep their decider.
 * - **Audited, announced once.** Every imported row writes an `audit_log` row
 *   (`import.*` actions, `after.source: "import:timeoff"`) in the transaction.
 *   Historical leave is not replayed to webhooks: the import writes one outbox event,
 *   `import.completed`, with counts and the file hash only. That includes the rollover
 *   step's carry corrections, which are audited as `import.allowance` without the
 *   rollover's usual `balance.adjusted` events.
 * - **A person's change.** Somebody starts an import, so every audit row and the event
 *   name that admin, through the import: `byUser(<admin>, "timeoff_import")`. The caller
 *   names them by email (`actorEmail`, the CLI's `--actor`); it is resolved after people
 *   are imported, so with `--create-company` it can be one of TimeOff's admins, and it
 *   must be an active admin of the target company, or the whole import rolls back.
 *
 * Called by `scripts/import-timeoff.mts` only, with database credentials and no
 * session, like the migrate and seed scripts: the `--actor` check stands in for the
 * session an admin action would have.
 */
import type { Transaction } from "@/db/types";
import { DomainError } from "@/domain/errors";
import { selectTimeOffCompany } from "@/modules/import/domain/timeoff-mapping";
import type { ServiceContext } from "@/server/context";
import type { AuditEntry } from "@/modules/audit/read-model";
import { findImportRunBySha, insertAuditEntries } from "@/modules/import/infrastructure/drizzle-imports.repository";
import { CROSS_COMPANY, crossCompany } from "@/db/tenant-scope";
import { inTransaction } from "@/modules/notifications";
import {
  actorEmailOf,
  importActorSource,
  refuse,
  type TimeOffImportInput,
  type TimeOffImportReport,
} from "@/modules/import/application/timeoff-import-shared";
import {
  importCounts,
  buildReport,
  recarryPool,
  recordCompletion,
  writeAllowances,
  writePeople,
  writeRequests,
} from "@/modules/import/application/timeoff-import-apply";
import {
  importDepartments,
  importHolidays,
  importLeaveTypes,
  planImport,
  resolveTarget,
  saveCompanySettings,
  selectPeople,
} from "@/modules/import/application/timeoff-import-setup";
import { reconcile } from "@/modules/import/application/timeoff-import-reconcile";

export { TIMEOFF_IMPORT_SOURCE } from "@/modules/import/application/timeoff-import-shared";
export type {
  ImportCounts,
  ReconciliationMismatch,
  ReconciliationRow,
  TimeOffImportInput,
  TimeOffImportReport,
} from "@/modules/import/application/timeoff-import-shared";

/** Carries the finished report out of a transaction that must roll back. */
class RollBack extends Error {
  constructor(readonly report: TimeOffImportReport) {
    super("rollback");
  }
}

/**
 * Runs the import (see the module comment).
 *
 * @returns The report, for a dry run, an applied import, or an `apply` rolled back over
 *   a balance mismatch.
 * @throws DomainError `import_refused` when the file was imported before, the company
 *   already holds a TimeOff import (even with `force`), the company is unknown or not
 *   empty (without `force`), the plan refuses (several companies or pool types), no
 *   active admin would remain, or `actorEmail` is not an active admin of the company
 *   after people are imported.
 * @throws DomainError `invalid_input` when `actorEmail` is not an email address.
 */
export async function importTimeOff(ctx: ServiceContext, input: TimeOffImportInput): Promise<TimeOffImportReport> {
  if (!/^[0-9a-f]{64}$/.test(input.source.sha256)) throw new DomainError("invalid_input", "The source hash must be SHA-256 hex.");
  // Before any work: a typo here should not cost a whole dry run.
  actorEmailOf(input.actorEmail);
  try {
    return await inTransaction(ctx, "companyId" in input.target ? input.target.companyId : crossCompany(CROSS_COMPANY.import), async (tx) => {
      const report = await runImport(ctx, tx, input);
      if (report.outcome !== "applied") throw new RollBack(report);
      return report;
    });
  } catch (err) {
    if (err instanceof RollBack) return err.report;
    throw err;
  }
}

async function runImport(ctx: ServiceContext, tx: Transaction, input: TimeOffImportInput): Promise<TimeOffImportReport> {
  const previous = await findImportRunBySha(tx, input.source.sha256);
  if (previous) {
    refuse(`This file was already imported on ${previous.createdAt.toISOString()} (import run ${previous.id}). Importing it again would duplicate everyone's history.`);
  }

  const timeoffCompany = selectTimeOffCompany(input.snapshot, input.timeoffCompanyId);
  const audit: AuditEntry[] = [];
  const target = await resolveTarget(tx, input, timeoffCompany);
  const { plan, timezone, currentYear } = await planImport(ctx, tx, input, timeoffCompany, target);
  const warnings = [...plan.warnings];
  const conflicts = [...plan.conflicts];
  const imported = await selectPeople(ctx, tx, plan, target, conflicts);

  const company = await saveCompanySettings(tx, target, plan, timezone, timeoffCompany.id, audit);
  const departments = await importDepartments(tx, company.id, plan, audit);
  const types = await importLeaveTypes(ctx, tx, company.id, plan, audit, warnings);
  const holidayRows = await importHolidays(tx, company.id, plan, audit);
  const newAccounts = await writePeople(tx, company.id, imported, departments.departmentId, audit);

  // Who is running it
  // After people are imported, so a new company's TimeOff admin can be named; nothing
  // has been audited yet, and a refusal rolls everything back.
  const source = await importActorSource(tx, company, input.actorEmail);

  const allowancePlan = await writeAllowances(tx, company.id, plan, imported, types.poolRow, audit);
  const requestRows = await writeRequests(ctx, tx, company.id, plan, imported, types.typeIdOf, audit);
  await insertAuditEntries(tx, source, audit);

  const { poolRow } = types;
  const recarried = poolRow ? await recarryPool(tx, { company, imported, poolRow, allowancePlan, currentYear, source }) : new Map();
  const { people, idOf, excluded } = imported;
  const reconciliation = await reconcile(tx, {
    companyId: company.id,
    plan,
    excluded,
    people: new Map(people.map((p) => [p.key, { id: idOf.get(p.key)!, email: p.email, name: p.name }])),
    poolRow,
    allowancePolicy: company.allowancePolicy,
    currentYear,
    recarried,
  });

  const counts = importCounts({
    plan,
    imported,
    newAccounts,
    departmentsCreated: departments.created,
    typeCounts: types.counts,
    holidaysCreated: holidayRows.length,
    allowanceRows: poolRow ? allowancePlan.length : 0,
    requestRows,
  });
  const report = buildReport(input, { company, created: target.created, source, plan, poolRow, counts, reconciliation, warnings, conflicts });
  if (report.outcome !== "applied") return report;
  await recordCompletion({ tx, input, companyId: company.id, source, report, counts, people: people.length, plan, holidaysCreated: holidayRows.length, requests: requestRows.length });
  return report;
}
