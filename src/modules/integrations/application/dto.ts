import "server-only";
/** What the integrations use cases hand to other code: plain values, never a table row (ADR-0009). */

/** An API key as the admin screen shows it. Never the key itself or its hash. */
export interface ApiKeyDto {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

/** Input for claiming due webhook deliveries. */
export interface ClaimDueDeliveriesInputDto {
  now: Date;
  leaseUntil: Date;
  limit: number;
}

/** A webhook delivery claimed for sending by a worker. */
export interface ClaimedWebhookDeliveryDto {
  id: string;
  companyId: string;
  endpointId: string;
  eventId: string;
  eventType: string;
  body: string;
  /** The attempt count after this claim: compare-and-set token for recording its outcome. */
  attempts: number;
  url: string;
  secretCiphertext: string;
}

/** Compare-and-set token identifying the claimed delivery attempt. */
export interface WebhookDeliveryClaimDto {
  id: string;
  attempts: number;
}

/** Outcome of one webhook delivery attempt. */
export type WebhookDeliveryOutcomeDto =
  | { status: "delivered"; at: Date; statusCode: number; latencyMs: number; excerpt: string | null }
  | {
      status: "pending" | "failed";
      at: Date;
      nextAttemptAt: Date;
      statusCode: number | null;
      latencyMs: number | null;
      error: string;
      excerpt: string | null;
    };
