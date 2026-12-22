"use server";

import { invitePerson, resendInvite, updatePerson } from "@/modules/people";
import type { FormState } from "@/components/forms/form-state";
import { adminAction } from "@/app/admin/admin-action";
import { editSchema, INVITE_MESSAGES, inviteSchema, PERSON_MESSAGES, personSchema } from "@/app/admin/people/person-input";
import { map } from "@/shared/lib/result";

/** Invite page: creates the person and emails them a sign-in link. */
export async function inviteAction(_prev: FormState, formData: FormData): Promise<FormState> {
  return adminAction(
    "person_invite",
    formData,
    inviteSchema,
    async (ctx, actor, input) => {
      return map(await invitePerson(ctx, actor, input), (person) => `Invited. ${person.email} will get an email with a sign-in link.`);
    },
    INVITE_MESSAGES,
  );
}

/** Person page: saves name, department, manager, role and self-approval. */
export async function updatePersonAction(_prev: FormState, formData: FormData): Promise<FormState> {
  return adminAction(
    "person_update",
    formData,
    editSchema,
    async (ctx, actor, { userId, ...input }) => {
      return map(await updatePerson(ctx, actor, userId, input), ({ requestsReassigned: n }) =>
        n === 0 ? "Saved." : `Saved. ${n} pending ${n === 1 ? "request" : "requests"} moved to another approver.`,
      );
    },
    PERSON_MESSAGES,
  );
}

export async function resendInviteAction(_prev: FormState, formData: FormData): Promise<FormState> {
  return adminAction(
    "person_resend_invite",
    formData,
    personSchema,
    async (ctx, actor, { userId }) => {
      return map(await resendInvite(ctx, actor, userId), (person) => `Sent. ${person.email} will get a new sign-in link.`);
    },
    { ...PERSON_MESSAGES, forbidden: "Reactivate them before sending a link.", rate_limited: INVITE_MESSAGES.rate_limited },
  );
}
