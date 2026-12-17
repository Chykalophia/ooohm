"use server";

import { deactivatePerson, reactivatePerson } from "@/modules/people";
import type { FormState } from "@/components/forms/form-state";
import { adminAction } from "@/app/admin/admin-action";
import { deactivationMessage } from "@/app/admin/people/deactivation-message";
import { PERSON_MESSAGES, personSchema } from "@/app/admin/people/person-input";

export async function deactivateAction(_prev: FormState, formData: FormData): Promise<FormState> {
  return adminAction(
    "person_deactivate",
    formData,
    personSchema,
    async (ctx, actor, { userId }) => {
      return deactivationMessage(await deactivatePerson(ctx, actor, userId));
    },
    PERSON_MESSAGES,
  );
}

export async function reactivateAction(_prev: FormState, formData: FormData): Promise<FormState> {
  return adminAction(
    "person_reactivate",
    formData,
    personSchema,
    async (ctx, actor, { userId }) => {
      await reactivatePerson(ctx, actor, userId);
      return "Reactivated. They can sign in again.";
    },
    PERSON_MESSAGES,
  );
}
