import { z } from "zod";
import { ROLES } from "@/domain/actor";
import { EMAIL_MAX_LENGTH, PERSON_NAME_MAX_LENGTH } from "@/modules/people/domain";
import { formFields } from "@/app/_lib/form-fields";

export const personFields = {
  name: formFields.text(PERSON_NAME_MAX_LENGTH * 2),
  role: z.enum(ROLES),
  departmentId: formFields.optionalId,
  // Only on the form when the company has levels: absent leaves the person's level as it is.
  levelId: z
    .string()
    .max(100)
    .optional()
    .transform((v) => (v === undefined ? undefined : v || null)),
  managerId: formFields.optionalId,
  canSelfApprove: formFields.checkbox,
};

export const inviteSchema = z.object({ email: formFields.text(EMAIL_MAX_LENGTH + 20), ...personFields });
export const editSchema = z.object({ userId: formFields.id, ...personFields });
export const personSchema = z.object({ userId: formFields.id });

export const INVITE_MESSAGES = {
  already_exists: "That email can't be invited. If they're already here, find them in People.",
  invalid_input: "Check the email and name, then try again.",
  rate_limited: "That's a lot of invites for one hour. Try again later.",
};

export const PERSON_MESSAGES = {
  not_found: "That person isn't in your company.",
  forbidden: "Only admins can do that.",
};
