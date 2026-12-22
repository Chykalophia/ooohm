import "server-only";
import type { Actor } from "@/domain/actor";
import { assertCanAdminister } from "@/domain/admin-permissions";
import { type CsvCell, toCsv } from "@/domain/csv";
import { DomainError } from "@/domain/errors";
import { RECORDS_EXPORTED_AUDIT_ACTION } from "@/domain/events";
import { shortStableId } from "@/modules/people/domain/person-deletion";
import { personLabel } from "@/modules/people/domain/person";
import { log } from "@/lib/log";
import type { ServiceContext } from "@/server/context";
import { recordAuditOnly } from "@/modules/audit/read-model";
import { findCompany, listLeaveTypesWithAllowance } from "@/modules/organisation/read-model";
import { listRecordYears, listRequestsForExport } from "@/modules/people/infrastructure/drizzle-person-deletion.repository";
import { findPerson } from "@/modules/people/infrastructure/drizzle-users.repository";
import { assertActiveAdmin } from "@/modules/audit/recording";
import { listAuditEntriesAbout } from "@/modules/audit";
import { loadBalances } from "@/modules/balances";
import { inTransaction } from "@/modules/notifications";
import { withCompany } from "@/server/tenant";
import { attempt, type ServiceResult } from "@/shared/lib/result";

const EXPORT_HEADER = [
  "record",
  "id",
  "date",
  "leave_type",
  "start_date",
  "end_date",
  "part_of_day",
  "days",
  "status",
  "note",
  "approver",
  "decided_at",
  "decision_note",
  "year",
  "allowance",
  "carried_over",
  "adjustment",
  "total",
  "used",
  "pending",
  "carried_out",
  "remaining",
  "action",
  "by",
  "changes",
] as const;

type ExportRow = Partial<Record<(typeof EXPORT_HEADER)[number], CsvCell>>;

/** Most audit entries the export holds; a person with more gets the newest ones. */
const EXPORT_AUDIT_MAX = 10_000;

type BalanceLookup = NonNullable<Awaited<ReturnType<typeof loadBalancesOrNull>>>;

function loadBalancesOrNull(ctx: ServiceContext, actor: Actor, args: Omit<Parameters<typeof loadBalances>[1], "companyId">) {
  return loadBalances(ctx.db, { companyId: actor.companyId, ...args }).catch((err: unknown) => {
    log.error({ err, companyId: actor.companyId }, "allowance_policy_unavailable");
    return null;
  });
}

type ExportType = Awaited<ReturnType<typeof listLeaveTypesWithAllowance>>[number];

function balanceRows(balanceOf: BalanceLookup, personId: string, years: readonly number[], types: readonly ExportType[]): ExportRow[] {
  const rows: ExportRow[] = [];
  for (const year of years) {
    for (const type of types) {
      const b = balanceOf(personId, type.id, year);
      if (b.used === 0 && b.pending === 0 && (!b.tracked || (b.allowance === 0 && b.carriedOver === 0 && b.adjustment === 0))) continue;
      rows.push({
        record: "balance",
        leave_type: type.name,
        year,
        used: b.used,
        pending: b.pending,
        ...(b.tracked
          ? { allowance: b.allowance, carried_over: b.carriedOver, adjustment: b.adjustment, total: b.total, carried_out: b.carriedOut, remaining: b.remaining }
          : { allowance: "unlimited" }),
      });
    }
  }
  return rows;
}

/** Audits the export and returns the person, in one transaction. */
async function auditExport(ctx: ServiceContext, actor: Actor, userId: string) {
  return inTransaction(ctx, actor.companyId, async (tx) => {
    await assertActiveAdmin(tx, actor);
    const row = await findPerson(tx, actor.companyId, userId);
    if (!row) throw new DomainError("not_found");
    await recordAuditOnly(tx, {
      source: actor.source,
      audit: {
        companyId: actor.companyId,
        action: RECORDS_EXPORTED_AUDIT_ACTION,
        entityType: "user",
        entityId: row.id,
        subjectUserId: row.id,
        before: null,
        after: null,
      },
    });
    return row;
  });
}

/**
 * A person's records as one CSV, for an admin to keep before deleting them: their leave
 * requests (with notes), their balance per leave type for every year they have an
 * allowance or booked leave, and the audit entries about them. One `record` column says
 * which kind each row is.
 *
 * Audited as `user.records_exported` (an audit row, no event: nothing changed). Once
 * downloaded, the file is outside OOOhm.
 *
 * @returns `ok` with the file name (by the person's short id, never their name) and the
 *   CSV text, or `err` with `forbidden`, `not_found` (another company's id, or someone
 *   deleted), or `no_company`.
 */
export function exportPersonRecords(ctx: ServiceContext, actor: Actor, userId: string): Promise<ServiceResult<{ fileName: string; csv: string }>> {
  return attempt(() => exportRecords(ctx, actor, userId));
}

async function exportRecords(ctx: ServiceContext, actor: Actor, userId: string): Promise<{ fileName: string; csv: string }> {
  return withCompany(ctx, actor.companyId, async (ctx) => {
    assertCanAdminister(actor);
    const person = await auditExport(ctx, actor, userId);
    const company = await findCompany(ctx.db, actor.companyId);
    if (!company) throw new DomainError("no_company");

    const [requests, years, types] = await Promise.all([
      listRequestsForExport(ctx.db, actor.companyId, person.id),
      listRecordYears(ctx.db, actor.companyId, person.id),
      listLeaveTypesWithAllowance(ctx.db, actor.companyId),
    ]);
    const rows: ExportRow[] = requests.map((r) => ({
      record: "leave_request",
      id: r.id,
      date: r.createdAt.toISOString(),
      leave_type: r.leaveTypeName,
      start_date: r.startDate,
      end_date: r.endDate,
      part_of_day: r.dayPortion,
      days: r.days,
      status: r.status,
      note: r.note,
      approver: r.approverName === null ? null : personLabel({ name: r.approverName, email: r.approverEmail ?? "" }),
      decided_at: r.decidedAt?.toISOString() ?? null,
      decision_note: r.decisionNote,
    }));

    if (years.length > 0 && types.length > 0) {
      const balanceOf = await loadBalancesOrNull(ctx, actor, { allowancePolicy: company.allowancePolicy, leaveTypes: types, userIds: [person.id], years });
      if (balanceOf) rows.push(...balanceRows(balanceOf, person.id, years, types));
    }

    for (const e of await listAuditEntriesAbout(ctx, actor, person.id, EXPORT_AUDIT_MAX)) {
      rows.push({ record: "audit", id: e.id, date: e.at.toISOString(), action: e.label, by: e.actorLabel, changes: e.changes.join("; ") });
    }

    return {
      fileName: `ooohm-records-${shortStableId(person.id)}.csv`,
      csv: toCsv(EXPORT_HEADER, rows.map((r) => EXPORT_HEADER.map((h) => r[h]))),
    };
  });
}
