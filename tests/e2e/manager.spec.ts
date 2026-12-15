import type { Page } from "@playwright/test";
import { expect, linkIn, test } from "./fixtures";
import { requestLeave } from "./helpers";

/** Waits until the person's "Your requests" shows `note` as approved. */
async function expectApproved(page: Page, note: string): Promise<void> {
  await expect(async () => {
    await page.goto("/requests");
    await expect(page.locator("li, article, section").filter({ hasText: note }).filter({ hasText: "Approved" }).first()).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000, intervals: [1_000] });
}

test("a manager approves a request from the Approvals inbox", async ({ browser, people, signIn }) => {
  const employee = await (await browser.newContext()).newPage();
  const manager = await (await browser.newContext()).newPage();
  await signIn(employee, people.employee);
  await requestLeave(employee, "2027-01-11", "2027-01-12", "Ski trip");

  await signIn(manager, people.manager);
  await manager.goto("/approvals");
  await expect(manager.getByText("Ski trip")).toBeVisible();
  await manager.getByRole("button", { name: "Approve" }).first().click();
  await expect(manager.getByText("Ski trip")).toHaveCount(0);

  await expectApproved(employee, "Ski trip");
});

test("a manager approves a request from the link in the email, once", async ({ browser, people, signIn, sink }) => {
  const employee = await (await browser.newContext()).newPage();
  await signIn(employee, people.employee);
  const since = Date.now();
  await requestLeave(employee, "2027-02-08", "2027-02-09", "Conference");
  const mail = await sink.waitFor(people.manager, { since, subject: /asked for/ });
  const link = linkIn(mail, "/approve/");

  // The link needs no sign-in: it is the manager's alone.
  const page = await (await browser.newContext()).newPage();
  await page.goto(link);
  await expect(page.getByRole("heading", { name: /Approve time off/ })).toBeVisible();
  await page.getByRole("button", { name: "Approve" }).click();
  await expectApproved(employee, "Conference");

  // Once the request is decided the same link no longer works.
  await page.goto(link);
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
});
