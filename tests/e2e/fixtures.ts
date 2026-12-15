import { readFileSync } from "node:fs";
import { expect, test as base, type Page } from "@playwright/test";
import { type Mail, type SmtpSink, startSmtpSink } from "./smtp-sink";

/** Who is who in the database `prepare.mts` made. */
export interface People {
  admin: string;
  manager: string;
  employee: string;
  otherCompanyRequestId: string;
  otherCompanyPersonId: string;
}

interface Fixtures {
  people: People;
  signIn: (page: Page, email: string) => Promise<void>;
}

/** The first link in `mail` that contains `fragment`. */
export function linkIn(mail: Mail, fragment: string): string {
  const match = new RegExp(`https?://[^\\s"'<>]*${fragment}[^\\s"'<>]*`).exec(mail.body);
  if (!match) throw new Error(`No link containing ${fragment} in: ${mail.subject}\n${mail.body.slice(0, 600)}`);
  return match[0].replaceAll("&amp;", "&");
}

export const test = base.extend<Fixtures, { sink: SmtpSink }>({
  sink: [
    async ({}, run) => {
      const sink = await startSmtpSink(Number(process.env.E2E_SMTP_PORT));
      await run(sink);
      await sink.close();
    },
    { scope: "worker" },
  ],
  people: async ({}, run) => {
    await run(JSON.parse(readFileSync(process.env.E2E_FIXTURE!, "utf8")) as People);
  },
  signIn: async ({ sink }, run) => {
    await run(async (page, email) => {
      const since = Date.now();
      const origin = process.env.E2E_BASE_URL!;
      const res = await page.request.post(`${origin}/api/auth/sign-in/magic-link`, { headers: { origin }, data: { email, callbackURL: "/" } });
      expect(res.ok(), `magic link request for ${email}`).toBe(true);
      const mail = await sink.waitFor(email, { since });
      await page.goto(linkIn(mail, "magic-link/verify"));
      await expect(page).not.toHaveURL(/sign-in/);
    });
  },
});

export { expect };
