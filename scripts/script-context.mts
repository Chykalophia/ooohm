/**
 * The `ServiceContext` for a command-line process (the rollover job, the importer, the
 * worker). None of them sends email or signs anyone in, so those refuse loudly rather
 * than drop anything silently; there is no app URL, and `defer` runs its task at once.
 */
import { type DatabaseConfig, tenantIsolation } from "../src/db/config";
import type { Database } from "../src/db/types";
import { STRICT_TARGET_POLICY, type TargetPolicy } from "../src/modules/integrations/domain/webhook-target";
import { type SecretBox, unavailableSecretBox } from "../src/lib/integration-crypto";
import type { ServiceContext } from "../src/server/context";
import { type AdapterRegistry, createAdapterRegistry } from "../src/modules/integrations/application/integrations/adapter";
import { createUuidIdGenerator } from "../src/shared/kernel/id-generator";

/**
 * @param database The config `db` was opened from: with `DATABASE_RLS=on` every read then names its company.
 * @param name The process as it reads in an error, e.g. "rollover job" gives "The rollover
 *   job does not send email."
 * @param options.secrets Default: a box that refuses, for processes without the key.
 * @param options.webhookTargets Default: {@link STRICT_TARGET_POLICY}.
 * @param options.adapters Default: an empty registry.
 * @param options.erasureDb The handle that may change `audit_log` (`DATABASE_ERASURE_URL`). Default: none, so `db` does.
 */
export function scriptContext(
  db: Database,
  database: DatabaseConfig,
  name: string,
  options: { secrets?: SecretBox; webhookTargets?: TargetPolicy; adapters?: AdapterRegistry; erasureDb?: Database } = {},
): ServiceContext {
  const refuse = (what: string) => async (): Promise<never> => {
    throw new Error(`The ${name} does not ${what}.`);
  };
  return {
    db,
    tenantIsolation: tenantIsolation(database),
    ...(options.erasureDb ? { erasureDb: options.erasureDb } : {}),
    ids: createUuidIdGenerator(),
    mailer: refuse("send email"),
    defer: (task) => void task(),
    appUrl: "",
    now: () => new Date(),
    issueSignInLink: refuse("sign anyone in"),
    secrets: options.secrets ?? unavailableSecretBox(`The ${name} holds no webhook encryption key.`),
    webhookTargets: options.webhookTargets ?? STRICT_TARGET_POLICY,
    adapters: options.adapters ?? createAdapterRegistry(),
  };
}
