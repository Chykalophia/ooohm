import "server-only";
/**
 * Admin use cases for levels: names people can be placed at (Intern, Senior) so
 * allowance rules can give them more or less time off. Levels are optional; a company
 * without any never sees them.
 */
import type { Actor } from "@/domain/actor";
import { assertCanAdminister } from "@/domain/admin-permissions";
import { DomainError } from "@/domain/errors";
import { ADMIN_EVENT_TYPES, type LevelEventPayload, type Unattributed } from "@/domain/events";
import { isUuid } from "@/domain/ids";
import { normalizeLevelName } from "@/modules/people/domain";
import type { ServiceContext } from "@/server/context";
import { isUniqueViolation } from "@/db/errors";
import type { LevelDto, LevelWithCountsDto } from "./dto";
import { toLevelDto } from "./read-model-queries";
import {
  deleteLevel as deleteLevelRow,
  findLevelByName,
  insertLevel,
  listLevelsWithCounts,
  lockLevel,
  renameLevel as renameLevelRow,
} from "@/modules/organisation/infrastructure/drizzle-levels.repository";
import { countLevelMembers } from "@/modules/people/read-model";
import { lockCompany } from "@/modules/organisation/infrastructure/drizzle-companies.repository";
import { assertActiveAdmin, recordAdminChange } from "@/modules/audit/recording";
import { removeRulesOf } from "@/modules/balances";
import { inTransaction } from "@/modules/notifications";
import { withCompany } from "@/server/tenant";
import { attempt, type ServiceResult } from "@/shared/lib/result";

function payload(row: LevelDto): Unattributed<LevelEventPayload> {
  return { levelId: row.id, name: row.name };
}

/** Runs `work`, turning a unique-name race into `already_exists`. */
async function uniqueName<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (isUniqueViolation(err, "levels_company_lower_name_uq")) throw new DomainError("already_exists");
    throw err;
  }
}

/**
 * The company's levels by name, with how many people (active or not) are at each.
 *
 * @throws DomainError `forbidden` for a non-admin.
 */
export async function listLevelsForAdmin(ctx: ServiceContext, actor: Actor): Promise<LevelWithCountsDto[]> {
  return withCompany(ctx, actor.companyId, async (ctx) => {
    assertCanAdminister(actor);
    return (await listLevelsWithCounts(ctx.db, actor.companyId)).map((row) => ({
      id: row.id,
      name: row.name,
      members: row.members,
      assigned: row.assigned,
    }));
  });
}

/** Creates a level; refused (as an `err`) with `forbidden`, `invalid_input`, or `already_exists` (same name, ignoring case). */
export function createLevel(ctx: ServiceContext, actor: Actor, rawName: string): Promise<ServiceResult<LevelDto>> {
  return attempt(() => addLevel(ctx, actor, rawName));
}

async function addLevel(ctx: ServiceContext, actor: Actor, rawName: string): Promise<LevelDto> {
  assertCanAdminister(actor);
  const name = normalizeLevelName(rawName);
  return uniqueName(() =>
    inTransaction(ctx, actor.companyId, async (tx) => {
      await assertActiveAdmin(tx, actor);
      if (await findLevelByName(tx, actor.companyId, name)) throw new DomainError("already_exists");
      const row = toLevelDto(await insertLevel(tx, { companyId: actor.companyId, name }));
      await recordAdminChange(tx, actor, {
        type: ADMIN_EVENT_TYPES.levelCreated,
        entityType: "level",
        entityId: row.id,
        before: null,
        after: { name: row.name },
        payload: payload(row),
      });
      return row;
    }),
  );
}

/** Renames a level; refused (as an `err`) with `forbidden`, `not_found`, `invalid_input`, or `already_exists`. */
export function renameLevel(ctx: ServiceContext, actor: Actor, id: string, rawName: string): Promise<ServiceResult<LevelDto>> {
  return attempt(() => changeLevelName(ctx, actor, id, rawName));
}

async function changeLevelName(ctx: ServiceContext, actor: Actor, id: string, rawName: string): Promise<LevelDto> {
  assertCanAdminister(actor);
  if (!isUuid(id)) throw new DomainError("not_found");
  const name = normalizeLevelName(rawName);
  return uniqueName(() =>
    inTransaction(ctx, actor.companyId, async (tx) => {
      await assertActiveAdmin(tx, actor);
      const beforeRow = await lockLevel(tx, actor.companyId, id);
      if (!beforeRow) throw new DomainError("not_found");
      const before = toLevelDto(beforeRow);
      if (before.name === name) return before;
      if (await findLevelByName(tx, actor.companyId, name, id)) throw new DomainError("already_exists");
      const after = toLevelDto(await renameLevelRow(tx, actor.companyId, id, name));
      await recordAdminChange(tx, actor, {
        type: ADMIN_EVENT_TYPES.levelRenamed,
        entityType: "level",
        entityId: id,
        before: { name: before.name },
        after: { name: after.name },
        payload: payload(after),
      });
      return after;
    }),
  );
}

/**
 * Deletes a level nobody is at. Its allowance rules go with it, each recorded as
 * removed; that changes nobody's allowance. One with people at it is refused, as for departments: move them first,
 * which is audited per person.
 *
 * Refused (as an `err`) with `forbidden`, `not_found`, or `level_not_empty`.
 */
export function deleteLevel(ctx: ServiceContext, actor: Actor, id: string): Promise<ServiceResult<void>> {
  return attempt(() => removeLevel(ctx, actor, id));
}

async function removeLevel(ctx: ServiceContext, actor: Actor, id: string): Promise<void> {
  assertCanAdminister(actor);
  if (!isUuid(id)) throw new DomainError("not_found");
  await inTransaction(ctx, actor.companyId, async (tx) => {
    // The company lock first, as rule changes take it, so a rule removed here is removed once.
    if (!(await lockCompany(tx, actor.companyId))) throw new DomainError("no_company");
    await assertActiveAdmin(tx, actor);
    const before = await lockLevel(tx, actor.companyId, id);
    if (!before) throw new DomainError("not_found");
    if ((await countLevelMembers(tx, id)) > 0) throw new DomainError("level_not_empty");
    await removeRulesOf(tx, actor, { levelId: id });
    await deleteLevelRow(tx, actor.companyId, id);
    await recordAdminChange(tx, actor, {
      type: ADMIN_EVENT_TYPES.levelDeleted,
      entityType: "level",
      entityId: id,
      before: { name: before.name },
      after: null,
      payload: payload(before),
    });
  });
}
