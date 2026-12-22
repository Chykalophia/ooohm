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
