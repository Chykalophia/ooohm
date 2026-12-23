import "server-only";
import type { Executor } from "@/db/types";
import { countLiveApiKeys as countLiveApiKeysQuery } from "@/modules/integrations/infrastructure/drizzle-api-keys.repository";
import {
  claimDueDeliveries as claimDueDeliveriesQuery,
  countLiveEndpoints as countLiveEndpointsQuery,
  recordDeliveryOutcome as recordDeliveryOutcomeQuery,
} from "@/modules/integrations/infrastructure/drizzle-webhooks.repository";
import type {
  ClaimDueDeliveriesInputDto,
  ClaimedWebhookDeliveryDto,
  WebhookDeliveryClaimDto,
  WebhookDeliveryOutcomeDto,
} from "./dto";

export function countLiveApiKeys(ex: Executor, companyId: string, createdBy?: string): Promise<number> {
  return countLiveApiKeysQuery(ex, companyId, createdBy);
}

export function countLiveEndpoints(ex: Executor, companyId: string, createdBy?: string): Promise<number> {
  return countLiveEndpointsQuery(ex, companyId, createdBy);
}

export async function claimDueDeliveries(
  ex: Executor,
  input: ClaimDueDeliveriesInputDto,
): Promise<ClaimedWebhookDeliveryDto[]> {
  const rows = await claimDueDeliveriesQuery(ex, input);
  return rows.map((row) => ({
    id: row.id,
    companyId: row.companyId,
    endpointId: row.endpointId,
    eventId: row.eventId,
    eventType: row.eventType,
    body: row.body,
    attempts: row.attempts,
    url: row.url,
    secretCiphertext: row.secretCiphertext,
  }));
}

export function recordDeliveryOutcome(
  ex: Executor,
  claim: WebhookDeliveryClaimDto,
  outcome: WebhookDeliveryOutcomeDto,
): Promise<boolean> {
  return recordDeliveryOutcomeQuery(ex, claim, outcome);
}
