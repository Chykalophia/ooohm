import "server-only";
/**
 * The first half of a TimeOff import run: the target company, the plan, who is imported,
 * and the company's settings, departments, leave types and holidays. Each step writes
 * inside the import's transaction and pushes its audit rows onto `audit`.
 */
import type { Transaction } from "@/db/types";
import type { Role } from "@/domain/actor";
import type { CalendarDate } from "@/domain/calendar-date";
import { COMPANY_NAME_MAX_LENGTH } from "@/modules/organisation/domain";
import { IMPORT_AUDIT_ACTIONS } from "@/domain/events";
import { isUuid } from "@/domain/ids";
import { oneLine } from "@/domain/text";
import {
  buildImportPlan,
  type ImportIssue,
  type ImportPlan,
  leaveTypeCodeFor,
  type PlannedPerson,
  timeOffTimeZone,
} from "@/modules/import/domain/timeoff-mapping";
import type { TimeOffCompany } from "@/modules/import/domain/timeoff-source";
import { todayInTimeZone, yearInTimeZone } from "@/lib/dates";
import type { ServiceContext } from "@/server/context";
import type { AuditEntry } from "@/modules/audit/read-model";
import { type CompanyRow, insertDepartment, insertLeaveType, type LeaveTypeRow, listAllLeaveTypes, lockCompany, updateCompany, updateLeaveType } from "@/modules/organisation/read-model";
import { insertMissingHolidays, listHolidaysInRange } from "@/modules/holidays";
import {
  countCompanyLeaveRequests,
  countRequestsByLeaveType,
  type ExistingAccount,
  findAccountsByEmail,
  findImportRunByCompany,
  insertCompany,
  listCompanyAccounts,
  listCompanyNames,
  listDepartmentsByName,
  lockCompaniesTable,
} from "@/modules/import/infrastructure/drizzle-imports.repository";
import {
  entry,
  leaveTypeSnapshot,
  refuse,
  TIMEOFF_IMPORT_SOURCE,
  type TimeOffImportInput,
} from "@/modules/import/application/timeoff-import-shared";

const ROLE_RANK: Readonly<Record<Role, number>> = { employee: 0, manager: 1, admin: 2 };

type TimeOffCompanyRecord = TimeOffCompany;

/** The company the import writes into, and the accounts it already has. */
export interface ImportTarget {
  company: CompanyRow;
  created: boolean;
  accounts: ExistingAccount[];
}

/** An existing company, locked, that holds no TimeOff import yet. */
async function lockExistingCompany(tx: Transaction, companyId: string): Promise<CompanyRow> {
  const found = isUuid(companyId) ? await lockCompany(tx, companyId) : undefined;
  if (!found) {
    const known = (await listCompanyNames(tx)).map((c) => `${c.id} (${c.name})`).join(", ");
    refuse(`There is no company ${companyId}. Companies: ${known || "none"}.`);
  }
  const company = found!;
  // After the lock, so two imports into one company cannot both pass this check.
  const imported = await findImportRunByCompany(tx, company.id, TIMEOFF_IMPORT_SOURCE);
  if (imported) {
    refuse(
      `Company "${company.name}" already holds a TimeOff import (${imported.sourceFileName}, ${imported.createdAt.toISOString()}, import run ${imported.id}). ` +
        `Importing another export into it would add every TimeOff leave a second time, so it is refused even with --force. ` +
        `To redo the import, restore the database backup taken before it (docs/deploy.md) and import the new export once.`,
    );
  }
  return company;
}

/** A new company, which only an empty deployment may have. */
async function createTargetCompany(tx: Transaction, rawName: string, timeoffCompany: TimeOffCompanyRecord): Promise<CompanyRow> {
  const name = oneLine(rawName);
  if (name.length === 0 || name.length > COMPANY_NAME_MAX_LENGTH) refuse(`Company names are 1 to ${COMPANY_NAME_MAX_LENGTH} characters.`);
  // v1 runs one company per deployment. Locked first; the seed takes the same lock
  // before its own check, so neither it nor another import can create one meanwhile.
  await lockCompaniesTable(tx);
  const existing = await listCompanyNames(tx);
  if (existing.length > 0) {
    const known = existing.map((c) => `${c.id} (${c.name})`).join(", ");
    refuse(
      `This deployment already has a company: ${known}. OOOhm runs one company per deployment, so --create-company only works on an empty database. ` +
        `Import into the existing company with --company ${existing[0]!.id} instead.`,
    );
  }
  return insertCompany(tx, { name, timezone: timeOffTimeZone(timeoffCompany) ?? "UTC", workingDays: [1, 2, 3, 4, 5] });
}

/** Finds or creates the target company, and refuses one that is not empty (without `force`). */
export async function resolveTarget(tx: Transaction, input: TimeOffImportInput, timeoffCompany: TimeOffCompanyRecord): Promise<ImportTarget> {
  let company: CompanyRow;
  let created = false;
  if ("companyId" in input.target) {
    company = await lockExistingCompany(tx, input.target.companyId);
  } else {
    company = await createTargetCompany(tx, input.target.createCompany, timeoffCompany);
    created = true;
  }
  const accounts = created ? [] : await listCompanyAccounts(tx, company.id);
  if (!created && !input.force) {
    const requests = await countCompanyLeaveRequests(tx, company.id);
    const others = accounts.filter((a) => !(a.role === "admin" && a.isActive));
    if (requests > 0 || others.length > 0) {
      refuse(
        `Company "${company.name}" already has ${requests} leave request(s) and ${others.length} member(s) besides its active admins. ` +
          `The import expects a freshly seeded company. Pass --force to import into it anyway: people with the same email are updated, not duplicated, ` +
          `and all of TimeOff's leave history is added next to the requests already there.`,
      );
    }
  }
  return { company, created, accounts };
}

/** The plan for this file, with dates read in the company's time zone. */
export async function planImport(
  ctx: ServiceContext,
  tx: Transaction,
  input: TimeOffImportInput,
  timeoffCompany: TimeOffCompanyRecord,
  target: ImportTarget,
): Promise<{ plan: ImportPlan; timezone: string; currentYear: number }> {
  const { company, created } = target;
  const timezone = timeOffTimeZone(timeoffCompany) ?? company.timezone;
  const today: CalendarDate = todayInTimeZone(timezone, ctx.now());
  const currentYear = yearInTimeZone(timezone, ctx.now());
  const existingHolidays = created ? [] : await listHolidaysInRange(tx, company.id, "0001-01-01", "9999-12-31");
  const plan = buildImportPlan(input.snapshot, {
    timeoffCompanyId: timeoffCompany.id,
    poolTypeName: input.poolType,
    mergePoolTypes: input.mergePoolTypes,
    currentYear,
    today,
    existingHolidays: new Set(existingHolidays.map((h) => h.date)),
  });
  return { plan, timezone, currentYear };
}

/** Who is imported (the plan's people minus those with an account elsewhere), and who already exists. */
export interface ImportedPeople {
  existingByEmail: ReadonlyMap<string, ExistingAccount>;
  /** TimeOff user keys left out because their email has an account in another company. */
  excluded: ReadonlySet<number>;
  people: PlannedPerson[];
  idOf: ReadonlyMap<number, string>;
  /** The role kept for a person: an existing account never loses rank. */
  roleOf: (p: PlannedPerson) => Role;
  /** Whether a person is active once imported. */
  isActiveAfter: (p: PlannedPerson) => boolean;
}

/**
 * Decides who is imported and refuses an import that would leave no active admin.
 * Pushes `email_in_other_company` conflicts onto `conflicts`.
 */
export async function selectPeople(
  ctx: ServiceContext,
  tx: Transaction,
  plan: ImportPlan,
  target: ImportTarget,
  conflicts: ImportIssue[],
): Promise<ImportedPeople> {
  const { company, accounts } = target;
  const existingByEmail = new Map((await findAccountsByEmail(tx, plan.people.map((p) => p.email))).map((a) => [a.email, a]));
  const excluded = new Set<number>();
  for (const p of plan.people) {
    const existing = existingByEmail.get(p.email);
    if (existing && existing.companyId !== company.id) {
      excluded.add(p.key);
      conflicts.push({ code: "email_in_other_company", email: p.email, timeoffId: p.key, message: `${p.email} already has an account in another company; not imported, nor their leave.` });
    }
  }
  const people = plan.people.filter((p) => !excluded.has(p.key));
  const idOf = new Map<number, string>(people.map((p) => [p.key, existingByEmail.get(p.email)?.id ?? ctx.ids.next()]));
  const roleOf = (p: PlannedPerson) => {
    const existing = existingByEmail.get(p.email);
    return existing && ROLE_RANK[existing.role] > ROLE_RANK[p.role] ? existing.role : p.role;
  };
  const isActiveAfter = (p: PlannedPerson) => existingByEmail.get(p.email)?.isActive ?? p.isActive;
  const importedEmails = new Set(people.map((p) => p.email));
  const activeAdmins =
    people.filter((p) => roleOf(p) === "admin" && isActiveAfter(p)).length +
    accounts.filter((a) => a.role === "admin" && a.isActive && !importedEmails.has(a.email)).length;
  if (activeAdmins === 0) {
    refuse("After the import the company would have no active admin, so nobody could manage it. Make someone an admin in TimeOff, or seed an admin first (SEED_ADMIN_EMAIL).");
  }
  return { existingByEmail, excluded, people, idOf, roleOf, isActiveAfter };
}

/** Sets the company's time zone and working days from TimeOff's, when they differ. Returns the company as it is now. */
export async function saveCompanySettings(
  tx: Transaction,
  target: ImportTarget,
  plan: ImportPlan,
  timezone: string,
  timeoffCompanyId: number,
  audit: AuditEntry[],
): Promise<CompanyRow> {
  let { company } = target;
  const settings = { name: company.name, timezone, workingDays: plan.company.workingDays, allowancePolicy: company.allowancePolicy };
  if (target.created || settings.timezone !== company.timezone || settings.workingDays.join() !== company.workingDays.join()) {
    const before = target.created ? null : { name: company.name, timezone: company.timezone, workingDays: company.workingDays };
    company = await updateCompany(tx, company.id, settings);
    audit.push(
      entry(company.id, IMPORT_AUDIT_ACTIONS.company, "company", company.id, null, before, {
        name: company.name,
        timezone: company.timezone,
        workingDays: company.workingDays,
        timeoffCompanyId,
      }),
    );
  }
  return company;
}

/** Creates the plan's departments that the company lacks; returns the id of each and how many were created. */
export async function importDepartments(
  tx: Transaction,
  companyId: string,
  plan: ImportPlan,
  audit: AuditEntry[],
): Promise<{ departmentId: Map<number, string>; created: number }> {
  const departmentsByName = await listDepartmentsByName(tx, companyId);
  const departmentId = new Map<number, string>();
  let created = 0;
  for (const d of plan.departments) {
    const existing = departmentsByName.get(d.name.toLowerCase());
    if (existing) {
      departmentId.set(d.key, existing.id);
      continue;
    }
    const row = await insertDepartment(tx, { companyId, name: d.name });
    departmentId.set(d.key, row.id);
    created++;
    audit.push(entry(companyId, IMPORT_AUDIT_ACTIONS.department, "department", row.id, null, null, { name: row.name, timeoffDepartmentId: d.key }));
  }
  return { departmentId, created };
}

/** What the leave types step did. */
export interface ImportedLeaveTypes {
  typeIdOf: Map<string, string>;
  poolRow: LeaveTypeRow | null;
  counts: { created: number; updated: number; archived: number };
}

/**
 * Matches the plan's leave types to the company's (by code or name), creating the rest;
 * existing types the plan does not have are archived, or kept (with a warning) if they
 * have requests.
 */
export async function importLeaveTypes(
  ctx: ServiceContext,
  tx: Transaction,
  companyId: string,
  plan: ImportPlan,
  audit: AuditEntry[],
  warnings: ImportIssue[],
): Promise<ImportedLeaveTypes> {
  const existingTypes = await listAllLeaveTypes(tx, companyId);
  const usedTypeIds = new Set<string>();
  const takenCodes = new Set(existingTypes.map((t) => t.code));
  const typeIdOf = new Map<string, string>();
  let poolRow: LeaveTypeRow | null = null;
  const counts = { created: 0, updated: 0, archived: 0 };
  for (const t of plan.leaveTypes) {
    const settingsOf = {
      countsAgainstAllowance: t.countsAgainstAllowance,
      defaultAllowanceDays: t.defaultAllowanceDays,
      carryoverEnabled: t.carryoverEnabled,
      carryoverMaxDays: t.carryoverMaxDays,
      // TimeOff's order, so the pool type leads the request form (its first type is the default).
      sortOrder: t.sortOrder,
    };
    const match = existingTypes.find((e) => !usedTypeIds.has(e.id) && (e.code === t.key || e.name.trim().toLowerCase() === t.name.toLowerCase()));
    let row: LeaveTypeRow;
    if (match) {
      usedTypeIds.add(match.id);
      row = await updateLeaveType(tx, companyId, match.id, { ...settingsOf, archivedAt: null });
      counts.updated++;
      audit.push(entry(companyId, IMPORT_AUDIT_ACTIONS.leaveType, "leave_type", row.id, null, leaveTypeSnapshot(match), { ...leaveTypeSnapshot(row), timeoffLeaveTypeIds: t.timeoffTypeIds }));
    } else {
      const code = takenCodes.has(t.key) ? leaveTypeCodeFor(t.name, takenCodes) : t.key;
      takenCodes.add(code);
      row = await insertLeaveType(tx, { companyId, code, name: t.name, color: t.color, isPaid: true, ...settingsOf });
      usedTypeIds.add(row.id);
      counts.created++;
      audit.push(entry(companyId, IMPORT_AUDIT_ACTIONS.leaveType, "leave_type", row.id, null, null, { ...leaveTypeSnapshot(row), timeoffLeaveTypeIds: t.timeoffTypeIds }));
    }
    typeIdOf.set(t.key, row.id);
    if (t.pool) poolRow = row;
  }
  await retireOtherTypes(ctx, tx, companyId, plan, existingTypes.filter((x) => !usedTypeIds.has(x.id) && x.archivedAt === null), { audit, warnings, counts });
  return { typeIdOf, poolRow, counts };
}

/** Existing types the import did not touch: kept after the imported ones when they have requests, else archived. */
async function retireOtherTypes(
  ctx: ServiceContext,
  tx: Transaction,
  companyId: string,
  plan: ImportPlan,
  unused: readonly LeaveTypeRow[],
  out: { audit: AuditEntry[]; warnings: ImportIssue[]; counts: { archived: number } },
): Promise<void> {
  const requestsByType = await countRequestsByLeaveType(tx, companyId);
  let nextSortOrder = plan.leaveTypes.length;
  for (const e of unused) {
    if ((requestsByType.get(e.id) ?? 0) > 0) {
      await updateLeaveType(tx, companyId, e.id, { sortOrder: nextSortOrder++ });
      out.warnings.push({ code: "leave_type_kept", message: `Leave type "${e.name}" is not in TimeOff but has requests; left active, after the imported types.` });
      continue;
    }
    const row = await updateLeaveType(tx, companyId, e.id, { archivedAt: ctx.now() });
    out.counts.archived++;
    out.audit.push(entry(companyId, IMPORT_AUDIT_ACTIONS.leaveType, "leave_type", row.id, null, leaveTypeSnapshot(e), leaveTypeSnapshot(row)));
  }
}

/** Inserts the plan's holidays the company lacks; returns the rows created. */
export async function importHolidays(tx: Transaction, companyId: string, plan: ImportPlan, audit: AuditEntry[]) {
  const holidayRows = await insertMissingHolidays(
    tx,
    companyId,
    plan.holidays.map((h) => ({ date: h.date, name: h.name })),
  );
  for (const h of holidayRows) {
    audit.push(entry(companyId, IMPORT_AUDIT_ACTIONS.holiday, "holiday", h.id, null, null, { date: h.date, name: h.name }));
  }
  return holidayRows;
}
