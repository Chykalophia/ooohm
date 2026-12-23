import "server-only";
/** The TimeOff import's reconciliation: TimeOff's balances against OOOhm's, through the balance code. */
import type { Transaction } from "@/db/types";
import { addDays } from "@/modules/balances/domain";
import type { ImportPlan } from "@/modules/import/domain/timeoff-mapping";
import { loadBalances } from "@/modules/balances";
import type { LeaveTypeDto } from "@/modules/organisation/read-model";
import type { ReconciliationMismatch, ReconciliationRow, TimeOffImportReport } from "@/modules/import/application/timeoff-import-shared";

/** What reconciling needs to know about the import. */
export interface ReconcileJob {
  companyId: string;
  plan: ImportPlan;
  excluded: ReadonlySet<number>;
  people: ReadonlyMap<number, { id: string; email: string; name: string }>;
  poolRow: LeaveTypeDto | null;
  allowancePolicy: string;
  currentYear: number;
  recarried: ReadonlyMap<string, { before: number; after: number }>;
}

/**
 * Compares TimeOff's balance with OOOhm's, through the same balance code the dashboard
 * uses, for every person and year the plan expects. Runs inside the import transaction,
 * after the rollover step, so it sees exactly what would be committed.
 */
export async function reconcile(tx: Transaction, job: ReconcileJob): Promise<TimeOffImportReport["reconciliation"]> {
  const expected = job.plan.expected.filter((e) => !job.excluded.has(e.personKey));
  const empty = { currentYear: job.currentYear, rows: [], mismatches: [], currentYearMismatches: 0 };
  if (!job.poolRow || expected.length === 0) return empty;
  const balanceOf = await loadBalances(tx, {
    companyId: job.companyId,
    allowancePolicy: job.allowancePolicy,
    leaveTypes: [job.poolRow],
    userIds: [...new Set(expected.map((e) => job.people.get(e.personKey)!.id))],
    years: [...new Set(expected.map((e) => e.year))],
  });

  const rows: ReconciliationRow[] = [];
  const mismatches: ReconciliationMismatch[] = [];
  for (const e of expected) {
    const person = job.people.get(e.personKey)!;
    const balance = balanceOf(person.id, job.poolRow.id, e.year);
    const ooohm = balance.tracked ? addDays(balance.remaining, balance.pending, balance.carriedOut) : null;
    const row: ReconciliationRow = {
      email: person.email,
      name: person.name,
      year: e.year,
      timeoff: e.timeoff.remaining,
      ooohm,
      diff: ooohm === null ? null : addDays(ooohm, -e.timeoff.remaining),
      pending: balance.pending,
      detail: e.timeoff,
    };
    rows.push(row);
    if (row.diff !== 0) mismatches.push({ ...row, reasons: mismatchReasons(job, e, person.id, ooohm) });
  }
  rows.sort((a, b) => a.email.localeCompare(b.email) || a.year - b.year);
  mismatches.sort((a, b) => a.email.localeCompare(b.email) || a.year - b.year);
  return { currentYear: job.currentYear, rows, mismatches, currentYearMismatches: mismatches.filter((m) => m.year === job.currentYear).length };
}

/** Why one person's balance differs, as far as the importer can tell. */
function mismatchReasons(job: ReconcileJob, e: ImportPlan["expected"][number], personId: string, ooohm: number | null): string[] {
  const reasons: string[] = [];
  for (const d of job.plan.leaveCostDifferences.filter((x) => x.personKey === e.personKey && x.year === e.year)) {
    reasons.push(
      d.reason === "personal_schedule"
        ? `TimeOff leave ${d.timeoffLeaveId}: ${d.timeoff} day(s) on their own TimeOff schedule, ${d.ooohm} on the company's working days.`
        : d.reason === "company_holiday"
          ? `TimeOff leave ${d.timeoffLeaveId}: TimeOff takes ${d.timeoff} day(s) in ${d.year}; OOOhm counts ${d.ooohm}, because the company already has a holiday in it that TimeOff does not.`
          : `TimeOff leave ${d.timeoffLeaveId}: TimeOff takes ${d.timeoff} day(s) in ${d.year} (its half-day rule), OOOhm counts ${d.ooohm}.`,
    );
  }
  const carry = job.recarried.get(personId);
  if (carry && e.year === job.currentYear) {
    reasons.push(`Carried over into ${e.year}: TimeOff stored ${carry.before}, OOOhm's year rollover computes ${carry.after} from ${e.year - 1}.`);
  }
  if (e.timeoff.beforeStart) reasons.push(`TimeOff shows nothing for ${e.year}: it is before their start date.`);
  if (ooohm === null) reasons.push(`OOOhm has no allowance for ${e.year} (outside their employment dates in TimeOff).`);
  if (reasons.length === 0) reasons.push("No known cause; compare the TimeOff detail with the person's OOOhm allowance page.");
  return reasons;
}
