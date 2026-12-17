"use server";

import { z } from "zod";
import { createWebhookEndpoint, rotateWebhookSecret, setWebhookEndpointEnabled, updateWebhookEndpoint } from "@/modules/integrations";
import type { FormState } from "@/components/forms/form-state";
import type { RevealState } from "@/components/forms/reveal-state";
import { adminAction, adminRevealAction } from "@/app/admin/admin-action";
import { formFields } from "@/app/_lib/form-fields";
import { endpointFields, endpointSchema, MESSAGES } from "@/app/admin/webhooks/endpoint-input";

export async function createEndpointAction(_prev: RevealState, formData: FormData): Promise<RevealState> {
  return adminRevealAction(
    "webhook_endpoint_create",
    endpointFields(formData),
    endpointSchema,
    async (ctx, actor, input) => {
      const { endpoint, secret } = await createWebhookEndpoint(ctx, actor, input);
      return { value: secret, message: "Endpoint added. Here is its signing secret.", href: `/admin/webhooks/${endpoint.id}` };
    },
    MESSAGES,
  );
}

export async function updateEndpointAction(_prev: FormState, formData: FormData): Promise<FormState> {
  return adminAction(
    "webhook_endpoint_update",
    endpointFields(formData),
    endpointSchema.extend({ id: formFields.id }),
    async (ctx, actor, { id, ...input }) => ((await updateWebhookEndpoint(ctx, actor, id, input)) ? "Saved." : "Nothing changed."),
    MESSAGES,
  );
}

export async function setEndpointEnabledAction(_prev: FormState, formData: FormData): Promise<FormState> {
  return adminAction(
    "webhook_endpoint_toggle",
    formData,
    z.object({ id: formFields.id, enabled: z.enum(["true", "false"]) }),
    async (ctx, actor, { id, enabled }) => {
      await setWebhookEndpointEnabled(ctx, actor, id, enabled === "true");
      return enabled === "true" ? "Turned on." : "Turned off. Nothing is sent until you turn it back on.";
    },
    MESSAGES,
  );
}

export async function rotateSecretAction(_prev: RevealState, formData: FormData): Promise<RevealState> {
  return adminRevealAction(
    "webhook_endpoint_rotate_secret",
    formData,
    z.object({ id: formFields.id }),
    async (ctx, actor, { id }) => ({ value: (await rotateWebhookSecret(ctx, actor, id)).secret, message: "New signing secret. The old one no longer works." }),
    MESSAGES,
  );
}
