import "server-only";
/**
 * Admin overrides of one person's allowance for one leave type and year.
 *
 * An override writes the allowance row's `days` (replacing the type's default for that
 * person and year) and `adjustment_days` (a correction on top), with a required reason.
 * It never writes `carried_over_days` directly: the year rollover owns that column.
 * Editing last year re-runs the rollover's step for that person and type in the same
 * transaction, so this year's carry follows at once; years before last are closed
 * (see `firstEditableAllowanceYear`). Lowering an allowance below what is already
 * booked is allowed; the balance then shows a negative remaining.
 */
import type { Transaction } from "@/db/types";
import type { Actor } from "@/domain/actor";
import { assertCanAdminister } from "@/domain/admin-permissions";
import { resolveAllowancePolicy } from "@/modules/balances/domain/allowance-policy";
import type { ChangeSource } from "@/domain/change-source";
import { DomainError } from "@/domain/errors";
import { isUuid } from "@/domain/ids";
import { type AllowanceEdit, assertAllowanceYear, normalizeAllowanceEdit } from "@/modules/balances/domain/leave-type-settings";
import { yearInTimeZone } from "@/lib/dates";
import type { ServiceContext } from "@/server/context";
import { type AllowanceRow, findAllowance, writeAllowanceOverride } from "@/modules/balances/infrastructure/drizzle-balances.repository";
import { findCompany } from "@/modules/organisation/read-model";
import { findLeaveTypeForAdmin } from "@/modules/organisation/read-model";
import { lockMember } from "@/modules/people/read-model";
import { assertActiveAdmin } from "@/modules/audit/recording";
import { recordAllowanceChange } from "@/modules/balances/application/allowance-changes";
import { recarryMemberLeaveType } from "@/modules/balances/application/rollover";
import type { LeaveTypeForRollover } from "@/modules/balances/application/roll-over-year";
import type { StoredAllowance } from "@/modules/balances/ports";
import { inTransaction } from "@/modules/notifications";
import { attempt, type ServiceResult } from "@/shared/lib/result";

export interface AllowanceOverrideInput extends AllowanceEdit {
  userId: string;
  leaveTypeId: string;
  year: number;
}

export interface AllowanceOverrideResult {
  row: StoredAllowance;
  /**
   * False when the amounts already matched: nothing was written or recorded, and the
   * reason was dropped. The caller must say so rather than report a save.
   */
  changed: boolean;
}

function toStoredAllowance(row: AllowanceRow): StoredAllowance {
  return {
    id: row.id,
    userId: row.userId,
    leaveTypeId: row.leaveTypeId,
    year: row.year,
    days: row.days,
    carriedOverDays: row.carriedOverDays,
    adjustmentDays: row.adjustmentDays,
  };
}

/**
 * Sets a person's allowance for one leave type and year (last year, this year or a
 * later one).
 *
 * Takes the person's member lock (`lockMember`, `FOR NO KEY UPDATE`) before reading or
 * writing the row, like submit and the year rollover: every writer of a person's balance
 * inputs takes it, so a submit in flight either sees the new allowance or finishes first.
 * Writes `audit_log` (`allowance.edited`, the reason in its `after`) and a
 * `balance.adjusted` event (`reason: "admin_edit"`) in the same transaction. An edit
 * to last year then recomputes the carry into this year, as the rollover would
 * (`allowance.carried_over` / `allowance.created`, attributed to the admin too).
 *
 * @returns `ok` with the row, or `err` with `forbidden`, `invalid_input` (amounts, reason,
 *   or a year before last), `not_found` (a person or leave type outside the actor's
 *   company), `no_company`, or `policy_unavailable` (editing last year under an unknown
 *   policy). A failure rolls everything back first.
 */
export function setAllowanceOverride(ctx: ServiceContext, actor: Actor, input: AllowanceOverrideInput): Promise<ServiceResult<AllowanceOverrideResult>> {
  return attempt(() => overrideAllowance(ctx, actor, input));
}

async function overrideAllowance(ctx: ServiceContext, actor: Actor, input: AllowanceOverrideInput): Promise<AllowanceOverrideResult> {
  assertCanAdminister(actor);
  const edit = normalizeAllowanceEdit(input);
  if (!isUuid(input.leaveTypeId)) throw new DomainError("not_found");

  return inTransaction(ctx, actor.companyId, async (tx) => {
    await assertActiveAdmin(tx, actor);
    const company = await findCompany(tx, actor.companyId);
    if (!company) throw new DomainError("no_company");
    const currentYear = yearInTimeZone(company.timezone, ctx.now());
    assertAllowanceYear(input.year, currentYear);
    const member = await lockMember(tx, actor.companyId, input.userId);
    if (!member) throw new DomainError("not_found");
    const leaveType = await findLeaveTypeForAdmin(tx, actor.companyId, input.leaveTypeId);
    if (!leaveType) throw new DomainError("not_found");
    return writeAllowance(tx, {
      company,
      currentYear,
      member,
      leaveType,
      year: input.year,
      days: edit.days,
      adjustmentDays: edit.adjustmentDays,
      reason: "admin_edit",
      source: actor.source,
      note: edit.reason,
    });
  });
}

/**
 * The write behind {@link setAllowanceOverride}, shared with the inbound sync
 * (`applyInboundSync`): sets `days` and `adjustment_days` of one allowance row (creating
 * it with nothing carried), records `audit_log` + `balance.adjusted` with `reason`, and,
 * for last year, re-carries into this year as the rollover would. Amounts that already
 * match write and record nothing.
 *
 * The caller has checked the year (`assertAllowanceYear`) and holds the person's member
 * lock (`lockMember`), inside `tx`.
 *
 * @throws DomainError `policy_unavailable` when last year is edited under an unknown policy.
 */
export async function writeAllowance(
  tx: Transaction,
  job: {
    company: { id: string; timezone: string; allowancePolicy: string };
    currentYear: number;
    member: { id: string; isActive: boolean; createdAt: Date };
    leaveType: LeaveTypeForRollover & { archivedAt: Date | null };
    year: number;
    days: number;
    adjustmentDays: number;
    reason: "admin_edit" | "sync";
    /** Recorded on the change and on any re-carry it causes. */
    source: ChangeSource;
    /** Free text kept in the audit row only (an admin's reason, or the sync's source). */
    note?: string;
  },
): Promise<AllowanceOverrideResult> {
  const { company, member, leaveType } = job;
  const where = { userId: member.id, leaveTypeId: leaveType.id, year: job.year };
  const before = await findAllowance(tx, where);
  if (before && before.days === job.days && before.adjustmentDays === job.adjustmentDays) return { row: toStoredAllowance(before), changed: false };
  const after = await writeAllowanceOverride(tx, { ...where, days: job.days, adjustmentDays: job.adjustmentDays });
  await recordAllowanceChange(tx, { companyId: company.id, reason: job.reason, before: before ?? null, after, source: job.source, note: job.note });
  if (job.year < job.currentYear && member.isActive) {
    await recarryMemberLeaveType(tx, {
      companyId: company.id,
      timezone: company.timezone,
      policy: resolveAllowancePolicy(company.allowancePolicy),
      member,
      leaveType,
      closingYear: job.year,
      source: job.source,
    });
  }
  return { row: toStoredAllowance(after), changed: true };
}
