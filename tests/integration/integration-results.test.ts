import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { DomainError } from "@/domain/errors";
import { issueCalendarFeed, renderCalendarFeed, revokeCalendarFeed } from "@/modules/calendar";
import { createApiKey, createWebhookEndpoint, listEventsForApi, revokeApiKey, sendWebhookPing } from "@/modules/integrations";
import { runFirstInstall } from "@/modules/jobs";
import { companyAudit, companyEvents, seedCompany } from "./fixtures";
import { createTestContext, createTestDatabase, skip, type TestDatabase } from "./harness";

/**
 * ADR-0003 for the integrations, calendar and install use cases: they return a
 * `ServiceResult`. An expected failure comes back as `err` (not a throw), after the
 * transaction has rolled back.
 */
describe("integration, calendar feed and install use cases return results", { skip }, () => {
  let t: TestDatabase;
  before(async () => {
    t = await createTestDatabase();
  });
  after(async () => {
    await t?.drop();
  });

  test("a feed issue that fails after its writes is an err value and leaves no row, audit or event; the old link still works", async () => {
    const co = await seedCompany(t.db, { ana: {} });
    const ctx = createTestContext(t.db);
    const first = await issueCalendarFeed(ctx, co.people.ana, "personal");
    assert.ok(first.ok);
    if (!first.ok) return;
    const feeds = () => t.db.select().from(schema.calendarFeedTokens).where(eq(schema.calendarFeedTokens.userId, co.people.ana.id));
    const [rowsBefore, auditBefore, eventsBefore] = await Promise.all([feeds(), companyAudit(t.db, co.companyId), companyEvents(t.db, co.companyId)]);

    // `appUrl` is read only to build the returned link, after the old link is revoked and
    // the new one inserted and recorded: failing there is a failure after the writes.
    const failing = Object.defineProperty({ ...ctx }, "appUrl", {
      get() {
        throw new DomainError("conflict", "Failed after writing.");
      },
    });
    const result = await issueCalendarFeed(failing, co.people.ana, "personal");

    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.error.code, "conflict");
    assert.deepEqual(await feeds(), rowsBefore, "no new link, and the old one is not revoked");
    assert.deepEqual(await companyAudit(t.db, co.companyId), auditBefore);
    assert.deepEqual(await companyEvents(t.db, co.companyId), eventsBefore);
    assert.ok(await renderCalendarFeed(ctx, first.value.token), "the old link still works");
  });

  test("refusals are err values: feeds, API keys, webhooks, the API and the first install", async () => {
    const co = await seedCompany(t.db, { boss: { role: "admin" }, ana: {} });
    const ctx = createTestContext(t.db);
    const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? null : r.error?.code);

    assert.equal(code(await revokeCalendarFeed(ctx, co.people.ana, "everyone" as never)), "invalid_input");
    assert.equal(code(await createApiKey(ctx, co.people.ana, { name: "Payroll" })), "forbidden");
    assert.equal(code(await revokeApiKey(ctx, co.people.boss, "not-a-key")), "not_found");
    const created = await createWebhookEndpoint(ctx, co.people.boss, { url: "http://hooks.example.com/x", description: "", eventTypes: ["leave.requested"] });
    assert.equal(code(created), "insecure_url");
    assert.equal(code(await sendWebhookPing(ctx, co.people.boss, "not-an-endpoint")), "not_found");
    const client = { keyId: "k", companyId: co.companyId, scopes: [] };
    assert.equal(code(await listEventsForApi(ctx, client, { limit: 10 })), "forbidden");
    assert.equal(code(await runFirstInstall(ctx, { token: "", companyName: "X", timezone: "UTC", adminName: "A", adminEmail: "a@example.org" }, undefined)), "forbidden");
  });
});
