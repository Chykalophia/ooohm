import "server-only";
/**
 * Admin use cases for leave types: create, edit, archive and restore, reorder.
 *
 * Types are never deleted: requests and allowances reference them, and history must
 * keep its names. Archiving hides a type from the request form; existing requests,
 * calendars and balances (where the person has an allowance or booked days of it)
 * still show it, and the year rollover skips it. Settings that feed balances (the default
 * allowance, counting against allowance, carryover) apply to every balance computed
 * from then on, since balances are computed, not stored.
 */
import type { Actor } from "@/domain/actor";
import { assertCanAdminister } from "@/domain/admin-permissions";
import { DomainError } from "@/domain/errors";
import { ADMIN_EVENT_TYPES, type AdminEventType, type LeaveTypeEventPayload, type Unattributed } from "@/domain/events";
import { isUuid } from "@/domain/ids";
import { type LeaveTypeSettings, normalizeLeaveTypeSettings } from "@/modules/balances/domain";
import type { Transaction } from "@/db/types";
import type { ServiceContext } from "@/server/context";
import { lockCompany } from "@/modules/organisation/infrastructure/drizzle-companies.repository";
import { isUniqueViolation } from "@/db/errors";
import type { LeaveTypeDto } from "./dto";
import { toLeaveTypeDto } from "./read-model-queries";
import {
  findLeaveTypeForAdmin,
  insertLeaveType,
  leaveTypeCodeTaken,
  listAllLeaveTypes,
  nextLeaveTypeSortOrder,
  updateLeaveType as updateLeaveTypeRow,
} from "@/modules/organisation/infrastructure/drizzle-leave-types.repository";
import { assertActiveAdmin, recordAdminChange } from "@/modules/audit/recording";
import { inTransaction } from "@/modules/notifications";
import { withCompany } from "@/server/tenant";
import { attempt, type ServiceResult } from "@/shared/lib/result";

/** The audited view of a leave type. */
function snapshot(row: LeaveTypeDto) {
  return {
    name: row.name,
    code: row.code,
    color: row.color,
    isPaid: row.isPaid,
    countsAgainstAllowance: row.countsAgainstAllowance,
    defaultAllowanceDays: row.defaultAllowanceDays,
    carryoverEnabled: row.carryoverEnabled,
    carryoverMaxDays: row.carryoverMaxDays,
    sortOrder: row.sortOrder,
    archived: row.archivedAt !== null,
  };
}

function payload(row: LeaveTypeDto): Unattributed<LeaveTypeEventPayload> {
  return { leaveTypeId: row.id, ...snapshot(row) };
}

/** Records a leave type change: its audit row and its `leave_type.*` event. */
export async function recordLeaveTypeChange(
  tx: Transaction,
  actor: Actor,
  type: AdminEventType,
  before: LeaveTypeDto | null,
  after: LeaveTypeDto,
): Promise<void> {
  await recordAdminChange(tx, actor, {
    type,
    entityType: "leave_type",
    entityId: after.id,
    before: before ? snapshot(before) : null,
    after: snapshot(after),
    payload: payload(after),
  });
}

/** Runs `work`, turning a code race into `already_exists`. */
async function uniqueCode<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (isUniqueViolation(err, "leave_types_company_code_uq")) throw new DomainError("already_exists");
    throw err;
  }
}

/**
 * Every leave type of the company: active ones in request-form order, then archived.
 *
 * @throws DomainError `forbidden` for a non-admin.
 */
export async function listLeaveTypesForAdmin(ctx: ServiceContext, actor: Actor): Promise<LeaveTypeDto[]> {
  return withCompany(ctx, actor.companyId, async (ctx) => {
    assertCanAdminister(actor);
    return (await listAllLeaveTypes(ctx.db, actor.companyId)).map(toLeaveTypeDto);
  });
}

/** @throws DomainError `forbidden` or `not_found`. */
export async function getLeaveTypeForAdmin(ctx: ServiceContext, actor: Actor, id: string): Promise<LeaveTypeDto> {
  return withCompany(ctx, actor.companyId, async (ctx) => {
    assertCanAdminister(actor);
    if (!isUuid(id)) throw new DomainError("not_found");
    const row = await findLeaveTypeForAdmin(ctx.db, actor.companyId, id);
    if (!row) throw new DomainError("not_found");
    return toLeaveTypeDto(row);
  });
}

/**
 * Creates a leave type, last in the request form's order.
 *
 * Refused (as an `err`) with `forbidden`, `no_company`, `invalid_input`, or `already_exists` (the code is taken).
 */
export function createLeaveType(ctx: ServiceContext, actor: Actor, input: LeaveTypeSettings): Promise<ServiceResult<LeaveTypeDto>> {
  return attempt(() => addLeaveType(ctx, actor, input));
}

async function addLeaveType(ctx: ServiceContext, actor: Actor, input: LeaveTypeSettings): Promise<LeaveTypeDto> {
  assertCanAdminister(actor);
  const settings = normalizeLeaveTypeSettings(input);
  return uniqueCode(() =>
    inTransaction(ctx, actor.companyId, async (tx) => {
      // Serialises creates, so two cannot take the same next sort order.
      if (!(await lockCompany(tx, actor.companyId))) throw new DomainError("no_company");
      await assertActiveAdmin(tx, actor);
      if (await leaveTypeCodeTaken(tx, actor.companyId, settings.code)) throw new DomainError("already_exists");
      const sortOrder = await nextLeaveTypeSortOrder(tx, actor.companyId);
      const row = toLeaveTypeDto(await insertLeaveType(tx, { companyId: actor.companyId, sortOrder, ...settings }));
      await recordLeaveTypeChange(tx, actor, ADMIN_EVENT_TYPES.leaveTypeCreated, null, row);
      return row;
    }),
  );
}

/**
 * Replaces a leave type's settings. Changing the code renames it on calendars and feeds;
 * changing a balance setting changes every balance computed from now on.
 *
 * @returns The type after the change (unchanged, with nothing recorded, when nothing differs).
 * Refused (as an `err`) with `forbidden`, `not_found`, `invalid_input`, or `already_exists`.
 */
export function updateLeaveType(ctx: ServiceContext, actor: Actor, id: string, input: LeaveTypeSettings): Promise<ServiceResult<LeaveTypeDto>> {
  return attempt(() => changeLeaveType(ctx, actor, id, input));
}

async function changeLeaveType(ctx: ServiceContext, actor: Actor, id: string, input: LeaveTypeSettings): Promise<LeaveTypeDto> {
  assertCanAdminister(actor);
  if (!isUuid(id)) throw new DomainError("not_found");
  const settings = normalizeLeaveTypeSettings(input);
  return uniqueCode(() =>
    inTransaction(ctx, actor.companyId, async (tx) => {
      await assertActiveAdmin(tx, actor);
      const beforeRow = await findLeaveTypeForAdmin(tx, actor.companyId, id);
      if (!beforeRow) throw new DomainError("not_found");
      const before = toLeaveTypeDto(beforeRow);
      const changed = (Object.keys(settings) as (keyof LeaveTypeSettings)[]).some((k) => settings[k] !== before[k]);
      if (!changed) return before;
      if (settings.code !== before.code && (await leaveTypeCodeTaken(tx, actor.companyId, settings.code, id))) {
        throw new DomainError("already_exists");
      }
      const after = toLeaveTypeDto(await updateLeaveTypeRow(tx, actor.companyId, id, settings));
      await recordLeaveTypeChange(tx, actor, ADMIN_EVENT_TYPES.leaveTypeUpdated, before, after);
      return after;
    }),
  );
}

/**
 * Archives (`archived: true`) or restores a leave type. Archived types leave the request
 * form; history, calendars and balances with an allowance or booked days keep showing
 * them. A restored type goes last.
 *
 * @returns The type after the change (unchanged, with nothing recorded, when already so).
 * Refused (as an `err`) with `forbidden`, `no_company`, or `not_found`.
 */
export function setLeaveTypeArchived(ctx: ServiceContext, actor: Actor, id: string, archived: boolean): Promise<ServiceResult<LeaveTypeDto>> {
  return attempt(() => changeLeaveTypeArchived(ctx, actor, id, archived));
}

async function changeLeaveTypeArchived(ctx: ServiceContext, actor: Actor, id: string, archived: boolean): Promise<LeaveTypeDto> {
  assertCanAdminister(actor);
  if (!isUuid(id)) throw new DomainError("not_found");
  return inTransaction(ctx, actor.companyId, async (tx) => {
    if (!(await lockCompany(tx, actor.companyId))) throw new DomainError("no_company");
    await assertActiveAdmin(tx, actor);
    const beforeRow = await findLeaveTypeForAdmin(tx, actor.companyId, id);
    if (!beforeRow) throw new DomainError("not_found");
    const before = toLeaveTypeDto(beforeRow);
    if ((before.archivedAt !== null) === archived) return before;
    const after = toLeaveTypeDto(
      archived
        ? await updateLeaveTypeRow(tx, actor.companyId, id, { archivedAt: ctx.now() })
        : await updateLeaveTypeRow(tx, actor.companyId, id, {
            archivedAt: null,
            sortOrder: await nextLeaveTypeSortOrder(tx, actor.companyId),
          }),
    );
    await recordLeaveTypeChange(tx, actor, archived ? ADMIN_EVENT_TYPES.leaveTypeArchived : ADMIN_EVENT_TYPES.leaveTypeUnarchived, before, after);
    return after;
  });
}

/** The most active leave types a reorder takes: far more than any company has. */
export const REORDER_MAX = 200;

/**
 * Puts the active leave types in the request form in `order` (their ids, first to last),
 * as dragged on the leave types page, then numbers them 0, 1, 2... Each type whose
 * position changed writes a `leave_type.reordered` audit row and event; a type already
 * in its place writes nothing. The first type is the form's default.
 *
 * `order` must name every active type exactly once: when it does not, the list changed
 * since the page loaded (a type added, archived or restored meanwhile) and nothing moves.
 *
 * @returns Whether anything moved.
 * Refused (as an `err`) with `forbidden`, `no_company`, `invalid_input` (not a list of
 * distinct ids), or `conflict` (not exactly the active types).
 */
export function reorderLeaveTypes(ctx: ServiceContext, actor: Actor, order: readonly string[]): Promise<ServiceResult<boolean>> {
  return attempt(() => moveLeaveTypes(ctx, actor, order));
}

async function moveLeaveTypes(ctx: ServiceContext, actor: Actor, order: readonly string[]): Promise<boolean> {
  assertCanAdminister(actor);
  if (order.length === 0 || order.length > REORDER_MAX || !order.every(isUuid) || new Set(order).size !== order.length) {
    throw new DomainError("invalid_input");
  }
  return inTransaction(ctx, actor.companyId, async (tx) => {
    // Serialises reorders, so two at once cannot interleave their renumbering.
    if (!(await lockCompany(tx, actor.companyId))) throw new DomainError("no_company");
    await assertActiveAdmin(tx, actor);
    const active = new Map((await listAllLeaveTypes(tx, actor.companyId)).filter((t) => t.archivedAt === null).map((t) => [t.id, toLeaveTypeDto(t)]));
    if (active.size !== order.length || !order.every((id) => active.has(id))) throw new DomainError("conflict");
    let moved = false;
    for (const [position, id] of order.entries()) {
      const before = active.get(id)!;
      if (before.sortOrder === position) continue;
      const after = toLeaveTypeDto(await updateLeaveTypeRow(tx, actor.companyId, id, { sortOrder: position }));
      await recordLeaveTypeChange(tx, actor, ADMIN_EVENT_TYPES.leaveTypeReordered, before, after);
      moved = true;
    }
    return moved;
  });
}
