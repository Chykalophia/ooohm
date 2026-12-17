import { z } from "zod";
import { WEBHOOK_DESCRIPTION_MAX_LENGTH, WEBHOOK_URL_MAX_LENGTH } from "@/modules/integrations/domain";
import { formFields } from "@/app/_lib/form-fields";

export const MESSAGES = {
  not_found: "That endpoint doesn't exist any more.",
  invalid_input: "Check the URL and description, and pick at least one event.",
  limit_reached: "That's as many endpoints as a company can have. Delete one you no longer use first.",
};

export const endpointSchema = z.object({
  url: formFields.text(WEBHOOK_URL_MAX_LENGTH + 100),
  description: formFields.text(WEBHOOK_DESCRIPTION_MAX_LENGTH * 2).optional().default(""),
  eventTypes: z.array(z.string().max(100)).max(100),
});

/** The form's fields, with the event type checkboxes as a list. */
export function endpointFields(formData: FormData) {
  return { ...Object.fromEntries(formData), eventTypes: formData.getAll("eventTypes") };
}
