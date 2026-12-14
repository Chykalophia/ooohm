import "server-only";
import type { Transaction } from "@/db/types";
import type { Actor } from "@/domain/actor";
import { ADMIN_EVENT_TYPES, type AllowanceRuleEventPayload, type Unattributed } from "@/domain/events";
import { deleteAllowanceRulesOf, type AllowanceRuleRow } from "@/modules/balances/infrastructure/drizzle-allowance-rules.repository";
import { recordAdminChange } from "@/server/services/admin-access";

export function snapshot(rule: AllowanceRuleRow) {
  return { leaveTypeId: rule.leaveTypeId, departmentId: rule.departmentId, levelId: rule.levelId, days: rule.days };
}

export function payload(rule: AllowanceRuleRow): Unattributed<AllowanceRuleEventPayload> {
  return { ruleId: rule.id, ...snapshot(rule) };
}

/**
 * Removes every rule of a department or level about to be deleted, recording
 * `allowance_rule.removed` for each (the foreign key would drop them silently). Nobody
 * is placed there any more, so no allowance moves.
 */
export async function removeRulesOf(tx: Transaction, actor: Actor, target: { departmentId: string } | { levelId: string }): Promise<void> {
  for (const rule of await deleteAllowanceRulesOf(tx, actor.companyId, target)) {
    await recordAdminChange(tx, actor, {
      type: ADMIN_EVENT_TYPES.allowanceRuleRemoved,
      entityType: "allowance_rule",
      entityId: rule.id,
      before: snapshot(rule),
      after: null,
      payload: payload(rule),
    });
  }
}
