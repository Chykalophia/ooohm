import "server-only";
/**
 * The second half of a TimeOff import run: writing people, allowances and leave requests,
 * the carry the nightly rollover would apply, and the report and completion record.
 * Everything runs inside the import's transaction.
 */
import type { Transaction } from "@/db/types";
import { resolveAllowancePolicy } from "@/modules/balances/domain";
import { ManagerApprovalRule, reassignApprover } from "@/modules/approvals/domain";
import type { ChangeSource } from "@/domain/change-source";
import { IMPORT_AUDIT_ACTIONS, IMPORT_EVENT_TYPES, type ImportCompletedPayload, type Unattributed } from "@/domain/events";
import type { ImportPlan, PlannedPerson } from "@/modules/import/domain/timeoff-mapping";
import type { ServiceContext } from "@/server/context";
import { type AuditEntry, recordChange } from "@/modules/audit/read-model";
import type { CompanyRow, LeaveTypeRow } from "@/modules/organisation/read-model";
import {
  insertAuditEntries,
  insertImportedAccounts,
  insertImportedRequests,
  insertImportRun,
  listAllowancesOf,
  type NewImportedRequest,
  updateImportedAccount,
  upsertAllowances,
} from "@/modules/import/infrastructure/drizzle-imports.repository";
import { findMembers, lockMember } from "@/modules/people/read-model";
import { loadApprovalContexts } from "@/modules/approvals";
import { recarryMemberLeaveType } from "@/modules/balances";
import {
  accountSnapshot,
  actorEmailOf,
  type AllowanceSnapshotInput,
  allowanceSnapshot,
  entry,
  type ImportCounts,
  TIMEOFF_IMPORT_SOURCE,
  type TimeOffImportInput,
  type TimeOffImportReport,
} from "@/modules/import/application/timeoff-import-shared";
import type { ImportedPeople } from "@/modules/import/application/timeoff-import-setup";

/** Inserts the people the company lacks, then updates (or links managers of) everyone, auditing each. Returns the new accounts. */
export async function writePeople(
  tx: Transaction,
  companyId: string,
  imported: ImportedPeople,
  departmentId: ReadonlyMap<number, string>,
  audit: AuditEntry[],
): Promise<PlannedPerson[]> {
  const { people, existingByEmail, idOf, roleOf } = imported;
  const newAccounts = people.filter((p) => !existingByEmail.has(p.email));
  await insertImportedAccounts(
    tx,
    newAccounts.map((p) => ({
      id: idOf.get(p.key)!,
      companyId,
      email: p.email,
      name: p.name,
      role: p.role,
      departmentId: p.departmentKey !== null ? (departmentId.get(p.departmentKey) ?? null) : null,
      canSelfApprove: p.canSelfApprove,
      isActive: p.isActive,
      createdAt: new Date(p.createdAt),
    })),
  );
  for (const p of people) {
    const existing = existingByEmail.get(p.email);
    const managerId = p.managerKey !== null ? (idOf.get(p.managerKey) ?? null) : null;
    const after = {
      name: p.name,
      role: roleOf(p),
      departmentId: p.departmentKey !== null ? (departmentId.get(p.departmentKey) ?? null) : null,
      managerId,
      canSelfApprove: p.canSelfApprove || (existing?.canSelfApprove ?? false),
    };
    if (existing || managerId !== null) await updateImportedAccount(tx, companyId, idOf.get(p.key)!, existing ? after : { managerId });
    audit.push(
      entry(companyId, IMPORT_AUDIT_ACTIONS.user, "user", idOf.get(p.key)!, idOf.get(p.key)!, existing ? accountSnapshot(existing) : null, {
        ...after,
        email: p.email,
        isActive: existing?.isActive ?? p.isActive,
        timeoffUserId: p.key,
      }),
    );
  }
  return newAccounts;
}

/** Writes the pool type's allowance rows for the imported people, auditing each. Returns the plan's rows for them. */
export async function writeAllowances(
  tx: Transaction,
  companyId: string,
  plan: ImportPlan,
  imported: ImportedPeople,
  poolRow: LeaveTypeRow | null,
  audit: AuditEntry[],
) {
  const { excluded, existingByEmail, idOf } = imported;
  const allowancePlan = plan.allowances.filter((a) => !excluded.has(a.personKey));
  if (poolRow && allowancePlan.length > 0) {
    const before = new Map(
      (await listAllowancesOf(tx, [...existingByEmail.values()].filter((a) => a.companyId === companyId).map((a) => a.id), poolRow.id)).map((r) => [
        `${r.userId}|${r.year}`,
        r,
      ]),
    );
    const written = await upsertAllowances(
      tx,
      allowancePlan.map((a) => ({
        userId: idOf.get(a.personKey)!,
        leaveTypeId: poolRow.id,
        year: a.year,
        days: a.days,
        carriedOverDays: a.carriedOverDays,
        adjustmentDays: a.adjustmentDays,
      })),
    );
    const planned = new Map(allowancePlan.map((a) => [`${idOf.get(a.personKey)}|${a.year}`, a]));
    for (const row of written) {
      const prior = before.get(`${row.userId}|${row.year}`);
      const source = planned.get(`${row.userId}|${row.year}`)!;
      audit.push(
        entry(companyId, IMPORT_AUDIT_ACTIONS.allowance, "allowance", row.id, row.userId, prior ? allowanceSnapshot(prior) : null, {
          ...allowanceSnapshot(row),
          timeoffAdjustment: source.timeoffAdjustment,
          employmentAdjustment: source.employmentAdjustment,
        }),
      );
    }
  }
  return allowancePlan;
}

/** An imported request as written, with the plan row it came from. */
type RequestRow = { request: NewImportedRequest; split: ImportPlan["requests"][number]["split"]; plan: ImportPlan["requests"][number]; timeoffApproverId: string | null };

/** Who approves each pending request: the person OOOhm's approval rule picks in the imported organisation. */
async function pendingApprovers(tx: Transaction, companyId: string, requestPlan: ImportPlan["requests"], idOf: ReadonlyMap<number, string>) {
  // Pending requests go to whoever OOOhm's approval rule picks in the imported org (the
  // manager, else their department's manager, else an admin), not TimeOff's stored approver; decided ones keep TimeOff's decider.
  const pendingApprover = new Map<string, string | null>();
  const pendingRequesters = [...new Set(requestPlan.filter((r) => r.status === "pending").map((r) => idOf.get(r.personKey)!))];
  if (pendingRequesters.length > 0) {
    const requesters = await findMembers(tx, companyId, pendingRequesters);
    const contexts = await loadApprovalContexts(tx, companyId, requesters);
    const rule = new ManagerApprovalRule();
    for (const [requesterId, context] of contexts) pendingApprover.set(requesterId, reassignApprover(rule, context));
  }
  return pendingApprover;
}

/** The leave requests as OOOhm rows, before they are written. */
function requestRowsOf(
  ctx: ServiceContext,
  companyId: string,
  requestPlan: ImportPlan["requests"],
  idOf: ReadonlyMap<number, string>,
  typeIdOf: ReadonlyMap<string, string>,
  pendingApprover: ReadonlyMap<string, string | null>,
): RequestRow[] {
  return requestPlan.map((r) => {
    // Never "now" for history: submit's rate limit counts requests created in the last minutes.
    const createdAt = new Date(r.createdAt ?? r.decidedAt ?? `${r.startDate}T00:00:00.000Z`);
    const userId = idOf.get(r.personKey)!;
    const timeoffApproverId = r.approverKey !== null ? (idOf.get(r.approverKey) ?? null) : null;
    const request: NewImportedRequest = {
      id: ctx.ids.next(),
      companyId,
      userId,
      leaveTypeId: typeIdOf.get(r.leaveTypeKey)!,
      startDate: r.startDate,
      endDate: r.endDate,
      dayPortion: r.dayPortion,
      days: r.days,
      note: r.note,
      status: r.status,
      approverId: r.status === "pending" ? (pendingApprover.get(userId) ?? null) : timeoffApproverId,
      decidedAt: r.status === "pending" ? null : r.decidedAt ? new Date(r.decidedAt) : createdAt,
      decisionNote: r.decisionNote,
      createdAt,
      updatedAt: createdAt,
    };
    return { request, split: r.split, plan: r, timeoffApproverId };
  });
}

/** Writes the leave requests and audits each. */
export async function writeRequests(
  ctx: ServiceContext,
  tx: Transaction,
  companyId: string,
  plan: ImportPlan,
  imported: ImportedPeople,
  typeIdOf: ReadonlyMap<string, string>,
  audit: AuditEntry[],
): Promise<RequestRow[]> {
  const requestPlan = plan.requests.filter((r) => !imported.excluded.has(r.personKey));
  const pendingApprover = await pendingApprovers(tx, companyId, requestPlan, imported.idOf);
  const requestRows = requestRowsOf(ctx, companyId, requestPlan, imported.idOf, typeIdOf, pendingApprover);
  await insertImportedRequests(tx, requestRows);
  for (const { request, plan: r, timeoffApproverId } of requestRows) {
    audit.push(
      entry(companyId, IMPORT_AUDIT_ACTIONS.leaveRequest, "leave_request", request.id, request.userId, null, {
        status: request.status,
        leaveTypeId: request.leaveTypeId,
        startDate: request.startDate,
        endDate: request.endDate,
        dayPortion: request.dayPortion,
        days: request.days,
        approverId: request.approverId,
        timeoffApproverId: timeoffApproverId !== request.approverId ? timeoffApproverId : undefined,
        decidedAt: request.decidedAt?.toISOString() ?? null,
        timeoffLeaveId: r.timeoffLeaveId,
        part: r.parts > 1 ? `${r.part} of ${r.parts}` : undefined,
      }),
    );
  }
  return requestRows;
}

/** What the recarry step needs. */
export interface RecarryJob {
  company: CompanyRow;
  imported: ImportedPeople;
  poolRow: LeaveTypeRow;
  allowancePlan: ImportPlan["allowances"];
  currentYear: number;
  source: ChangeSource;
}

/**
 * What the nightly year rollover will do to last year's carry. Audited like every imported
 * row, and attributed the same way (the import caused the carry, so it is the import's
 * change, not the nightly process's), without the rollover's `balance.adjusted` events:
 * the import announces itself with `import.completed` only.
 */
export async function recarryPool(tx: Transaction, job: RecarryJob): Promise<Map<string, { before: number; after: number }>> {
  const { company, imported, poolRow, allowancePlan, currentYear, source } = job;
  const { people, idOf, isActiveAfter } = imported;
  const recarried = new Map<string, { before: number; after: number }>();
  const recarryAudit: AuditEntry[] = [];
  const recordRecarry = async (_tx: Transaction, change: { reason: string; before: AllowanceSnapshotInput | null; after: AllowanceSnapshotInput & { id: string } }) => {
    recarryAudit.push(
      entry(company.id, IMPORT_AUDIT_ACTIONS.allowance, "allowance", change.after.id, change.after.userId, change.before ? allowanceSnapshot(change.before) : null, {
        ...allowanceSnapshot(change.after),
        reason: change.reason,
      }),
    );
  };
  const policy = resolveAllowancePolicy(company.allowancePolicy);
  const carried = new Map(allowancePlan.filter((a) => a.year === currentYear).map((a) => [idOf.get(a.personKey)!, a.carriedOverDays]));
  for (const p of people.filter((x) => isActiveAfter(x) && carried.has(idOf.get(x.key)!))) {
    const member = await lockMember(tx, company.id, idOf.get(p.key)!);
    if (!member) continue;
    const result = await recarryMemberLeaveType(tx, {
      companyId: company.id,
      timezone: company.timezone,
      policy,
      member,
      leaveType: poolRow,
      closingYear: currentYear - 1,
      source,
      record: recordRecarry,
    });
    if (result.carried > 0) recarried.set(member.id, { before: carried.get(member.id)!, after: Number.NaN });
  }
  if (recarried.size > 0) {
    const rows = await listAllowancesOf(tx, [...recarried.keys()], poolRow.id);
    for (const r of rows.filter((x) => x.year === currentYear)) recarried.get(r.userId)!.after = r.carriedOverDays;
  }
  await insertAuditEntries(tx, source, recarryAudit);
  return recarried;
}

/** What the report's counts are made of. */
export interface CountsInput {
  plan: ImportPlan;
  imported: ImportedPeople;
  newAccounts: readonly PlannedPerson[];
  departmentsCreated: number;
  typeCounts: ImportCounts["leaveTypes"];
  holidaysCreated: number;
  allowanceRows: number;
  requestRows: readonly RequestRow[];
}

export function importCounts(c: CountsInput): ImportCounts {
  const { plan, imported, requestRows } = c;
  const { people, excluded, isActiveAfter } = imported;
  return {
    people: {
      created: c.newAccounts.length,
      updated: people.length - c.newAccounts.length,
      active: people.filter((p) => isActiveAfter(p)).length,
      inactive: people.filter((p) => !isActiveAfter(p)).length,
    },
    departments: { created: c.departmentsCreated, reused: plan.departments.length - c.departmentsCreated },
    leaveTypes: c.typeCounts,
    holidays: { created: c.holidaysCreated, alreadyThere: plan.holidays.length - c.holidaysCreated },
    allowances: c.allowanceRows,
    leaveRequests: {
      total: requestRows.length,
      pending: requestRows.filter((r) => r.request.status === "pending").length,
      approved: requestRows.filter((r) => r.request.status === "approved").length,
      rejected: requestRows.filter((r) => r.request.status === "rejected").length,
      cancelled: requestRows.filter((r) => r.request.status === "cancelled").length,
    },
    skipped: {
      users: plan.skipped.users + excluded.size,
      leaves: plan.skipped.leaves + plan.requests.filter((r) => excluded.has(r.personKey) && r.part === 1).length,
    },
  };
}

/** What recording a completed import needs. */
export interface CompletionJob {
  tx: Transaction;
  input: TimeOffImportInput;
  companyId: string;
  source: ChangeSource;
  report: TimeOffImportReport;
  counts: ImportCounts;
  people: number;
  plan: ImportPlan;
  holidaysCreated: number;
  requests: number;
}

/** Records the `import_runs` row and the one `import.completed` event, for an applied import. */
export async function recordCompletion(job: CompletionJob): Promise<void> {
  const { tx, input, companyId, source, report, counts, plan } = job;
  const run = await insertImportRun(tx, {
    companyId,
    source: TIMEOFF_IMPORT_SOURCE,
    sourceSha256: input.source.sha256,
    sourceFileName: input.source.fileName,
    counts,
    report: { ...report, importRunId: null },
  });
  report.importRunId = run.id;
  const payload: Unattributed<ImportCompletedPayload> = {
    importRunId: run.id,
    source: TIMEOFF_IMPORT_SOURCE,
    sourceSha256: input.source.sha256,
    counts: {
      people: job.people,
      departments: plan.departments.length,
      leaveTypes: plan.leaveTypes.length,
      holidays: job.holidaysCreated,
      allowances: counts.allowances,
      leaveRequests: job.requests,
    },
    mismatches: report.reconciliation.mismatches.length,
  };
  await recordChange(tx, {
    source,
    // Flat fields, so the audit viewer can show them; the full counts are in import_runs.
    audit: entry(companyId, IMPORT_AUDIT_ACTIONS.completed, "import_run", run.id, null, null, {
      fileName: input.source.fileName,
      sourceSha256: input.source.sha256,
      ...payload.counts,
      mismatches: report.reconciliation.mismatches.length,
      warnings: report.warnings.length,
      conflicts: report.conflicts.length,
    }),
    event: { companyId, type: IMPORT_EVENT_TYPES.completed, payload },
  });
}

/** The report of a run, before it is committed. */
export function buildReport(
  input: TimeOffImportInput,
  c: { company: CompanyRow; created: boolean; source: { userId: string }; plan: ImportPlan; poolRow: LeaveTypeRow | null; counts: ImportCounts; reconciliation: TimeOffImportReport["reconciliation"]; warnings: TimeOffImportReport["warnings"]; conflicts: TimeOffImportReport["conflicts"] },
): TimeOffImportReport {
  const blocked = c.reconciliation.currentYearMismatches > 0 && !input.acceptMismatch;
  const outcome: TimeOffImportReport["outcome"] = !input.apply ? "dry_run" : blocked ? "rolled_back" : "applied";
  const { company, poolRow, plan } = c;
  return {
    outcome,
    source: input.source,
    company: { id: company.id, name: company.name, created: c.created, timezone: company.timezone, workingDays: company.workingDays },
    actor: { userId: c.source.userId, email: actorEmailOf(input.actorEmail) },
    importRunId: null,
    poolLeaveType: poolRow
      ? {
          code: poolRow.code,
          name: poolRow.name,
          mergedFrom: input.snapshot.leaveTypes
            .filter((t) => plan.leaveTypes.find((p) => p.pool)?.timeoffTypeIds.includes(t.id))
            .map((t) => t.name),
        }
      : null,
    counts: c.counts,
    reconciliation: c.reconciliation,
    warnings: c.warnings,
    conflicts: c.conflicts,
  };
}
