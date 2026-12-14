"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { deleteWebhookEndpoint, redeliverWebhook, sendWebhookPing } from "@/modules/integrations";
import type { FormState } from "@/components/forms/form-state";
import { adminAction } from "@/app/admin/admin-action";
import { formFields } from "@/app/_lib/form-fields";
import { MESSAGES } from "@/app/admin/webhooks/endpoint-input";

export async function sendPingAction(_prev: FormState, formData: FormData): Promise<FormState> {
  return adminAction(
    "webhook_endpoint_ping",
    formData,
    z.object({ id: formFields.id }),
    async (ctx, actor, { id }) => {
      await sendWebhookPing(ctx, actor, id);
      return "Test event queued. It shows below once it's sent, usually within a few seconds.";
    },
    { ...MESSAGES, conflict: "Turn the endpoint on first." },
  );
}

export async function redeliverAction(_prev: FormState, formData: FormData): Promise<FormState> {
  return adminAction(
    "webhook_redeliver",
    formData,
    z.object({ endpointId: formFields.id, deliveryId: formFields.id }),
    async (ctx, actor, { endpointId, deliveryId }) => {
      await redeliverWebhook(ctx, actor, endpointId, deliveryId);
      return "Queued again.";
    },
    { ...MESSAGES, not_found: "That delivery doesn't exist any more.", conflict: "It's already queued, or the endpoint is off." },
  );
}

/** Deletes the endpoint, then leaves its page (which no longer exists) for the list. */
export async function deleteEndpointAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const state = await adminAction(
    "webhook_endpoint_delete",
    formData,
    z.object({ id: formFields.id }),
    async (ctx, actor, { id }) => {
      await deleteWebhookEndpoint(ctx, actor, id);
      return "Deleted.";
    },
    MESSAGES,
  );
  if (state.status === "success") redirect("/admin/webhooks");
  return state;
}
