/**
 * End-to-end demo setup against a database (DATABASE_URL, or OOOHM_DB=embedded while the
 * app is stopped), acting as the seeded admin (SEED_ADMIN_EMAIL) through the same services
 * the admin screens call:
 *
 *   tsx --conditions=react-server tests/e2e/demo-setup.mts key
 *   tsx --conditions=react-server tests/e2e/demo-setup.mts endpoint <url> <secret-file>
 *   tsx --conditions=react-server tests/e2e/demo-setup.mts leave <YYYY-MM-DD>
 *
 * `key` prints a new API key; `endpoint` adds a webhook endpoint for leave events and
 * writes its secret to <secret-file>; `leave` submits a one-day request for the admin.
 * For local trials only (it needs WEBHOOK_ENCRYPTION_KEY, and uses the development URL
 * policy); never against production.
 */
import { writeFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { resolveDatabaseConfig } from "../../src/db/config";
import { openDatabase } from "../../src/db/connect";
import * as schema from "../../src/db/schema";
import { toActor } from "../../src/domain/actor";
import { createSecretBox } from "../../src/lib/integration-crypto";
import type { ServiceContext } from "../../src/server/context";
import { createAdapterRegistry } from "@/modules/integrations/adapter";
import { createUuidIdGenerator } from "../../src/shared/kernel/id-generator";
import { createApiKey } from "@/modules/integrations";
import { submitLeaveRequest } from "../../src/modules/leave";
import { createWebhookEndpoint } from "@/modules/integrations";
import { unwrapped } from "../support/unwrapped";
import { firstRow } from "../support/rows";

const [command, ...args] = process.argv.slice(2);
/** The command's argument at `i`; exits with a usage error when it is missing. */
const arg = (i: number): string => {
  const value = args[i];
  if (value === undefined) throw new Error(`"${command}" needs argument ${i + 1}`);
  return value;
};
const handle = await openDatabase(resolveDatabaseConfig(process.env), { purpose: "the e2e demo setup", max: 2 });
const { db } = handle;
const ctx: ServiceContext = {
  db,
  ids: createUuidIdGenerator(),
  mailer: async () => {},
  defer: (task) => void task(),
  appUrl: "http://localhost",
  now: () => new Date(),
  issueSignInLink: async () => "",
  secrets: createSecretBox(process.env.WEBHOOK_ENCRYPTION_KEY!),
  webhookTargets: { allowInsecure: true, allowPrivate: true },
  adapters: createAdapterRegistry(),
};

try {
  const admin = firstRow(await db.select().from(schema.user).where(eq(schema.user.email, process.env.SEED_ADMIN_EMAIL!.toLowerCase())), "seed admin");
  const actor = toActor(admin)!;
  if (command === "key") {
    const { key } = await unwrapped(createApiKey(ctx, actor, { name: "End-to-end demo" }));
    console.log(key);
  } else if (command === "endpoint") {
    // Read both arguments first: the secret is shown only once, so a missing file must not leave an endpoint behind.
    const url = arg(0);
    const secretFile = arg(1);
    const { endpoint, secret } = await unwrapped(createWebhookEndpoint(ctx, actor, {
      url,
      description: "End-to-end demo receiver",
      eventTypes: ["leave.requested", "leave.approved", "leave.cancelled"],
    }));
    writeFileSync(secretFile, secret);
    console.log(endpoint.id);
  } else if (command === "leave") {
    const type = firstRow(await db.select().from(schema.leaveTypes).where(eq(schema.leaveTypes.companyId, actor.companyId)).orderBy(schema.leaveTypes.sortOrder), "leave type");
    const request = await unwrapped(submitLeaveRequest(ctx, actor, { leaveTypeId: type.id, startDate: arg(0), endDate: arg(0), dayPortion: "full" }));
    console.log(request.id);
  } else {
    throw new Error(`Unknown command "${command}"`);
  }
} finally {
  await handle.close();
}
