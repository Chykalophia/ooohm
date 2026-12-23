import "server-only";
/**
 * Admin use cases for the company's own settings: name, time zone, working days, the
 * allowance policy, whether time off needs approval, the deletion grace option, what people see of each other's time off and the appearance (theme, accent, corners, logo). v1 runs one company per deployment;
 * the company is always the actor's.
 */
import type { Transaction } from "@/db/types";
import type { Actor } from "@/domain/actor";
import { createHash } from "node:crypto";
import { type AppearanceInput, normalizeAppearance, readAppearance } from "@/modules/organisation/domain/appearance";
import { readLogoImage, readStoredLogo } from "@/modules/organisation/domain/company-logo";
import { assertCanAdminister } from "@/domain/admin-permissions";
import { ALLOWANCE_POLICY_KEYS } from "@/modules/balances/domain";
import { readApprovalMode } from "@/modules/approvals/domain";
import { type CompanySettingsInput, normalizeCompanySettings, supportedTimeZones } from "@/modules/organisation/domain/company-settings";
import { DomainError } from "@/domain/errors";
import { ADMIN_EVENT_TYPES, type CompanyEventPayload, type Unattributed } from "@/domain/events";
import type { ServiceContext } from "@/server/context";
import type { CompanyDto, CompanyPatch } from "./dto";
import { toCompanyDto } from "./read-model-queries";
import { findCompany, lockCompany, updateCompany } from "@/modules/organisation/infrastructure/drizzle-companies.repository";
import { assertActiveAdmin, recordAdminChange } from "@/modules/audit/recording";
import { NOTHING_RECOUNTED, type RecountOutcome, recountLeave } from "@/modules/leave";
import { commitThenNotify, inTransaction } from "@/modules/notifications";
import { withCompany } from "@/server/tenant";
import { attempt, type ServiceResult } from "@/shared/lib/result";

function snapshot(row: CompanyDto) {
  return {
    name: row.name,
    timezone: row.timezone,
    workingDays: row.workingDays,
    allowancePolicy: row.allowancePolicy,
    deletionGrace: row.deletionGrace,
    managersSeeDetails: row.managersSeeDetails,
    approvalMode: readApprovalMode(row.approvalMode),
    colleagueVisibility: row.colleagueVisibility,
    departmentScoping: row.departmentScoping,
    ...readAppearance(row),
    logo: readStoredLogo(row),
  };
}

/**
 * Inside `tx`: locks the company, checks the actor is still an active admin, applies
 * `change` (after that check, so input is only judged for an admin) and, when anything
 * differs, saves it and records `company.updated` with the audit row.
 *
 * @returns The company before and after; `changed` is false (nothing written or
 *   recorded) when the change leaves it as it was.
 * @throws DomainError `no_company`, `forbidden`, or whatever `change` throws.
 */
async function changeCompany(
  tx: Transaction,
  actor: Actor,
  change: (before: CompanyDto) => CompanyPatch,
): Promise<{ before: CompanyDto; after: CompanyDto; changed: boolean }> {
  const beforeRow = await lockCompany(tx, actor.companyId);
  if (!beforeRow) throw new DomainError("no_company");
  const before = toCompanyDto(beforeRow);
  await assertActiveAdmin(tx, actor);
  const settings = change(before);
  if (JSON.stringify(snapshot({ ...before, ...settings })) === JSON.stringify(snapshot(before))) return { before, after: before, changed: false };
  const after = toCompanyDto(await updateCompany(tx, actor.companyId, settings));
  const payload: Unattributed<CompanyEventPayload> = { companyId: after.id, ...snapshot(after) };
  await recordAdminChange(tx, actor, {
    type: ADMIN_EVENT_TYPES.companyUpdated,
    entityType: "company",
    entityId: after.id,
    before: snapshot(before),
    after: snapshot(after),
    payload,
  });
  return { before, after, changed: true };
}

/**
 * The company's settings and the choices the form offers: every supported time zone
 * (plus the stored one, should it be an alias outside that list) and every registered
 * allowance policy.
 *
 * @throws DomainError `forbidden` or `no_company`.
 */
export async function getCompanySettings(
  ctx: ServiceContext,
  actor: Actor,
): Promise<{ company: CompanyDto; timeZones: string[]; allowancePolicies: string[] }> {
  return withCompany(ctx, actor.companyId, async (ctx) => {
    assertCanAdminister(actor);
    const row = await findCompany(ctx.db, actor.companyId);
    if (!row) throw new DomainError("no_company");
    const company = toCompanyDto(row);
    const zones = [...supportedTimeZones()];
    if (!zones.includes(company.timezone)) zones.push(company.timezone);
    return { company, timeZones: zones.sort(), allowancePolicies: [...ALLOWANCE_POLICY_KEYS] };
  });
}

/**
 * Saves the company's settings. A new time zone changes which day is "today" from now
 * on. New working days change how days are counted, so the pending and approved
 * requests in years still open are recounted with them ({@link recountLeave}); past
 * years keep their counts. Turning approval off (`approvalMode: "heads_up"`) applies to
 * requests sent from then on: requests already waiting stay with their approver.
 *
 * @returns The settings after the change (unchanged, with nothing recorded, when nothing
 *   differs) and what the recount changed.
 *   Refused (as an `err`) with `forbidden`, `no_company`, `invalid_input`, or as {@link recountLeave}.
 */
export function updateCompanySettings(
  ctx: ServiceContext,
  actor: Actor,
  input: CompanySettingsInput,
): Promise<ServiceResult<{ company: CompanyDto; recount: RecountOutcome }>> {
  return attempt(() => saveCompanySettings(ctx, actor, input));
}

async function saveCompanySettings(
  ctx: ServiceContext,
  actor: Actor,
  input: CompanySettingsInput,
): Promise<{ company: CompanyDto; recount: RecountOutcome }> {
  assertCanAdminister(actor);
  return commitThenNotify(ctx, actor.companyId, async (tx) => {
    const { before, after, changed } = await changeCompany(tx, actor, (b) => ({
      deletionGrace: b.deletionGrace,
      managersSeeDetails: b.managersSeeDetails,
      approvalMode: readApprovalMode(b.approvalMode),
      colleagueVisibility: b.colleagueVisibility,
      departmentScoping: b.departmentScoping,
      ...normalizeCompanySettings(input, b.timezone),
    }));
    const workingDaysChanged = JSON.stringify(after.workingDays) !== JSON.stringify(before.workingDays);
    if (!changed || !workingDaysChanged) return { result: { company: after, recount: NOTHING_RECOUNTED }, notify: [] };
    const { outcome, notify } = await recountLeave(tx, ctx, actor, { kind: "working_days", previous: before.workingDays });
    return { result: { company: after, recount: outcome }, notify };
  });
}

/**
 * Saves the company's appearance: the theme everyone sees, an optional accent colour
 * and the corner style. It changes how the app looks for every person at once; nothing
 * about leave or balances.
 *
 * @returns The company after the change (unchanged, with nothing recorded, when nothing differs).
 *   Refused (as an `err`) with `forbidden`, `no_company`, or `invalid_input`.
 */
export function updateCompanyAppearance(ctx: ServiceContext, actor: Actor, input: AppearanceInput): Promise<ServiceResult<CompanyDto>> {
  return attempt(() => saveCompanyAppearance(ctx, actor, input));
}

async function saveCompanyAppearance(ctx: ServiceContext, actor: Actor, input: AppearanceInput): Promise<CompanyDto> {
  assertCanAdminister(actor);
  return inTransaction(ctx, actor.companyId, async (tx) => (await changeCompany(tx, actor, () => normalizeAppearance(input))).after);
}

/**
 * Sets the company's logo, shown instead of the OOOhm mark in the header, on the
 * sign-in page and at the top of emails. The file is judged by its bytes
 * ({@link readLogoImage}), and only after the actor is known to be an admin.
 *
 * @returns The company after the change (unchanged, with nothing recorded, for the same file).
 *   Refused (as an `err`) with `forbidden`, `no_company`, or `invalid_input` (not a PNG or JPEG within the limits).
 */
export function updateCompanyLogo(ctx: ServiceContext, actor: Actor, bytes: Uint8Array): Promise<ServiceResult<CompanyDto>> {
  return attempt(() => saveCompanyLogo(ctx, actor, bytes));
}

async function saveCompanyLogo(ctx: ServiceContext, actor: Actor, bytes: Uint8Array): Promise<CompanyDto> {
  assertCanAdminister(actor);
  return inTransaction(ctx, actor.companyId, async (tx) => {
    const result = await changeCompany(tx, actor, () => {
      const image = readLogoImage(bytes);
      return {
        logo: bytes,
        logoSha256: createHash("sha256").update(bytes).digest("hex"),
        logoType: image.contentType,
        logoWidth: image.width,
        logoHeight: image.height,
      };
    });
    return result.after;
  });
}

/**
 * Removes the company's logo, bytes and all, so the OOOhm mark shows again. Emails
 * already sent lose their image and show the company's name instead.
 *
 * @returns The company after the change (unchanged, with nothing recorded, when it had no logo).
 *   Refused (as an `err`) with `forbidden` or `no_company`.
 */
export function removeCompanyLogo(ctx: ServiceContext, actor: Actor): Promise<ServiceResult<CompanyDto>> {
  return attempt(() => clearCompanyLogo(ctx, actor));
}

async function clearCompanyLogo(ctx: ServiceContext, actor: Actor): Promise<CompanyDto> {
  assertCanAdminister(actor);
  return inTransaction(
    ctx,
    actor.companyId,
    async (tx) =>
      (await changeCompany(tx, actor, () => ({ logo: null, logoSha256: null, logoType: null, logoWidth: null, logoHeight: null }))).after,
  );
}
