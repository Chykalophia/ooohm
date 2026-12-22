"use server";

import { z } from "zod";
import { map } from "@/shared/lib/result";
import { MAX_ALLOWANCE_DAYS } from "@/modules/balances/domain";
import { formatCount } from "@/lib/format";
import { removeAllowanceRule, setAllowanceRule } from "@/modules/balances";
import type { FormState } from "@/components/forms/form-state";
import { adminAction } from "@/app/admin/admin-action";
import { formFields } from "@/app/_lib/form-fields";

const MESSAGES = {
  not_found: "That leave type, department or level doesn't exist any more.",
  invalid_input: `Pick a department, a level or both, and 0 to ${MAX_ALLOWANCE_DAYS} days in steps of 0.1.`,
  conflict: "Someone else just set that rule. Reload to see it.",
};

/** "3 people's allowances moved with it." when rows followed the change. */
function moved(n: number): string {
  return n > 0 ? ` ${formatCount(n, "allowance", "allowances")} for this year moved with it.` : "";
}

export async function setAllowanceRuleAction(_prev: FormState, formData: FormData): Promise<FormState> {
  return adminAction(
    "allowance_rule_set",
    formData,
    z.object({ leaveTypeId: formFields.id, departmentId: formFields.optionalId, levelId: formFields.optionalId, days: formFields.number }),
    async (ctx, actor, input) => {
      return map(await setAllowanceRule(ctx, actor, input), (rule) => `Saved.${moved(rule.allowancesUpdated)}`);
    },
    MESSAGES,
  );
}

export async function removeAllowanceRuleAction(_prev: FormState, formData: FormData): Promise<FormState> {
  return adminAction(
    "allowance_rule_remove",
    formData,
    z.object({ id: formFields.id }),
    async (ctx, actor, { id }) => {
      return map(await removeAllowanceRule(ctx, actor, id), (removed) => `Removed.${moved(removed.allowancesUpdated)}`);
    },
    MESSAGES,
  );
}
