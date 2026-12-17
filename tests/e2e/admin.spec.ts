import { expect, linkIn, test } from "./fixtures";

test("an admin invites a person, who signs in from the emailed link", async ({ browser, page, people, signIn, sink }) => {
  await signIn(page, people.admin);
  const since = Date.now();
  await page.goto("/admin/people/new");
  await page.getByLabel("Email").fill("newhire@example.com");
  await page.getByLabel("Name", { exact: true }).fill("Nina Newhire");
  await page.getByRole("button", { name: "Send invite" }).click();

  const mail = await sink.waitFor("newhire@example.com", { since });
  const invitee = await (await browser.newContext()).newPage();
  await invitee.goto(linkIn(mail, "magic-link/verify"));
  await expect(invitee.getByRole("heading", { name: "Your time off" })).toBeVisible();

  await page.goto("/admin/people");
  await expect(page.getByText("Nina Newhire")).toBeVisible();
});

test("an admin changes a person's allowance", async ({ page, people, signIn }) => {
  await signIn(page, people.admin);
  await page.goto("/admin/people");
  await page.getByRole("link", { name: /^Eli/ }).click();
  await page.getByRole("link", { name: "Change allowances" }).click();
  await page.getByRole("button", { name: "Change PTO allowance" }).click();
  await page.getByLabel("Allowance for 2026").fill("30");
  await page.getByLabel("Reason").fill("Long service");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("of 30 days")).toBeVisible();
});

test("an admin adds a company holiday", async ({ page, people, signIn }) => {
  await signIn(page, people.admin);
  await page.goto("/admin/holidays");
  await page.getByLabel("First day").fill("2026-12-28");
  await page.getByLabel("Name", { exact: true }).fill("Winter closure");
  await page.getByRole("button", { name: "Add holiday" }).click();
  await expect(page.getByText("Winter closure", { exact: true })).toBeVisible();
  await expect(page.getByText("Monday, December 28, 2026")).toBeVisible();
});
