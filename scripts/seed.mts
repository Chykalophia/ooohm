/**
 * Idempotent first-run seed: one company, its first admin, the default leave types,
 * and the admin's allowances for the current year. It runs only until the instance is
 * set up: once a company exists it changes nothing, on every path, so a first admin who
 * was later deleted is never re-created, unless an operator runs it once with
 * `SEED_ON_DEPLOY=force` (below). The migrate service (and `pnpm start:embedded`)
 * runs it on every start, so anything it can't safely decide is logged and skipped
 * rather than thrown (a throw would block startup).
 *
 *   SEED_COMPANY_NAME   default "My Company"
 *   SEED_ADMIN_EMAIL    required
 *   SEED_ADMIN_NAME     default: the part of the email before "@"
 *   SEED_ON_DEPLOY      "force" seeds an instance that is already set up (a company
 *                       exists) anyway, creating SEED_ADMIN_EMAIL as an admin if no user
 *                       has that address. Set it for one run, then remove it.
 *
 *   tsx scripts/seed.mts --if-production
 *                       the Vercel build step: seeds only when VERCEL_ENV is "production"
 *                       and SEED_ADMIN_EMAIL is set (and, as always, no company exists yet).
 */
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { resolveDatabaseConfig } from "../src/db/config";
import { openDatabase } from "../src/db/connect";
import * as schema from "../src/db/schema";
import { CROSS_COMPANY, crossCompany, scopeTransaction } from "../src/db/tenant-scope";
import { nonEmptyEnv } from "../src/lib/integration-env";
import { yearInTimeZone } from "../src/lib/dates";
import { DEFAULT_LEAVE_TYPES } from "../src/modules/jobs/domain/install";

const args = process.argv.slice(2);
const unknown = args.filter((a) => a !== "--if-production");
if (unknown.length > 0) {
  console.error(`Unknown argument: ${unknown.join(" ")}. Usage: seed.mts [--if-production]`);
  process.exit(2);
}
if (args.includes("--if-production")) {
  const vercelEnv = process.env.VERCEL_ENV?.trim();
  if (vercelEnv !== "production") {
    console.log(`Skipping seed: VERCEL_ENV is "${vercelEnv ?? "unset"}", not "production". Only production builds seed.`);
    process.exit(0);
  }
  if (!process.env.SEED_ADMIN_EMAIL?.trim()) {
    console.log("Skipping seed: SEED_ADMIN_EMAIL is not set.");
    process.exit(0);
  }
}

const config = resolveDatabaseConfig(nonEmptyEnv(process.env));
const adminEmail = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
if (adminEmail && !z.email().safeParse(adminEmail).success) {
  throw new Error(`SEED_ADMIN_EMAIL is not a valid email address: "${adminEmail}"`);
}

const companyName = process.env.SEED_COMPANY_NAME?.trim() || "My Company";


const handle = await openDatabase(config, { purpose: "pnpm db:seed", max: 1 });
const { db } = handle;

// Every seed runs only until the instance is set up: once a company exists it skips,
// unless SEED_ON_DEPLOY=force. Otherwise a first admin who was deleted (their email
// tombstoned) would be created again, as an admin, on the next start. Checked under the
// lock below.
const force = process.env.SEED_ON_DEPLOY?.trim() === "force";
let alreadySetUp = false;

if (!adminEmail) {
  // Invite-only: on a fresh database the seed admin is the only way anyone can sign in.
  const [anyUser] = await db.select({ id: schema.user.id }).from(schema.user).limit(1);
  await handle.close();
  if (!anyUser) {
    console.error("SEED_ADMIN_EMAIL is not set and no users exist yet, so nobody could sign in. Set it in .env.");
    process.exit(1);
  }
  console.log("SEED_ADMIN_EMAIL is not set; users already exist. Skipping seed.");
  process.exit(0);
}
const adminName = process.env.SEED_ADMIN_NAME?.trim() || adminEmail.split("@")[0] || adminEmail;

/** The row an `insert ... returning` gave back; Postgres always returns one for a plain insert. */
function returned<T>(rows: T[], what: string): T {
  const [row] = rows;
  if (!row) throw new Error(`Inserting the ${what} returned no row.`);
  return row;
}

await db.transaction(async (tx) => {
  // The seed sets an instance up, like the first install: it may write before any company exists.
  await scopeTransaction(tx, crossCompany(CROSS_COMPANY.install));
  // v1 runs one company per deployment. With more than one, "the" company is ambiguous.
  // The same lock as the TimeOff import's --create-company, taken before the check, so
  // the two cannot both see no company and each create one.
  await tx.execute(sql`LOCK TABLE ${schema.companies} IN SHARE ROW EXCLUSIVE MODE`);
  const companies = await tx.select().from(schema.companies).limit(2);
  if (companies.length > 0 && !force) {
    alreadySetUp = true;
    console.log("Skipping seed: this instance is already set up (a company exists). Set SEED_ON_DEPLOY=force for one run to seed anyway.");
    return;
  }
  if (companies.length > 0) {
    console.log("SEED_ON_DEPLOY=force: seeding an instance that is already set up. Remove the variable after this run.");
  }
  if (companies.length > 1) {
    console.log("More than one company exists; the first-run seed doesn't apply. Skipping.");
    return;
  }
  let company = companies[0];
  if (!company) {
    company = returned(await tx.insert(schema.companies).values({ name: companyName }).returning(), "company");
    console.log(`Created company "${company.name}".`);
  }

  for (const [i, lt] of DEFAULT_LEAVE_TYPES.entries()) {
    await tx
      .insert(schema.leaveTypes)
      .values({ companyId: company.id, sortOrder: i, ...lt })
      .onConflictDoNothing({ target: [schema.leaveTypes.companyId, schema.leaveTypes.code] });
  }

  let admin = (await tx.select().from(schema.user).where(eq(schema.user.email, adminEmail)))[0];
  if (!admin) {
    const inserted = await tx
      .insert(schema.user)
      .values({
        id: randomUUID(),
        email: adminEmail,
        name: adminName,
        emailVerified: true,
        companyId: company.id,
        role: "admin",
        canSelfApprove: true,
      })
      .returning();
    admin = returned(inserted, "admin");
    console.log(`Created admin ${admin.email}.`);
  }
  // There is a company and a first admin now: the web setup (/setup) closes for good.
  await tx.insert(schema.installation).values({ method: "seed" }).onConflictDoNothing();
  // Never grant allowances to someone who isn't (or is no longer) this company's admin.
  if (admin.companyId !== company.id || admin.role !== "admin" || !admin.isActive) {
    console.log(`${admin.email} exists but isn't an active admin of this company. Skipping allowances.`);
    return;
  }

  const year = yearInTimeZone(company.timezone);
  const types = await tx
    .select()
    .from(schema.leaveTypes)
    .where(eq(schema.leaveTypes.companyId, company.id));
  for (const lt of types) {
    if (lt.defaultAllowanceDays === null) continue;
    await tx
      .insert(schema.allowances)
      .values({ userId: admin.id, leaveTypeId: lt.id, year, days: lt.defaultAllowanceDays })
      .onConflictDoNothing({
        target: [schema.allowances.userId, schema.allowances.leaveTypeId, schema.allowances.year],
      });
  }
});

await handle.close();
if (!alreadySetUp) console.log("Seed complete.");
