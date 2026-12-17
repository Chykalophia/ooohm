import { expect, test } from "./fixtures";

test("another company's ids show the not-found page, and nothing about them", async ({ page, people, signIn }) => {
  await signIn(page, people.admin);
  for (const path of [`/requests/${people.otherCompanyRequestId}`, `/admin/people/${people.otherCompanyPersonId}`, `/team/${people.otherCompanyPersonId}`]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "Page not found" }), path).toBeVisible();
    await expect(page.getByText("Oscar"), path).toHaveCount(0);
  }
  await page.goto("/approvals");
  await expect(page.getByText("Oscar")).toHaveCount(0);
});
