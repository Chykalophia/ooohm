import { expect, type Page } from "@playwright/test";

/** Picks `iso` (YYYY-MM-DD) in the date field called `field` ("From" or "To") by typing it into its picker. */
export async function pickDate(page: Page, field: "From" | "To", iso: string): Promise<void> {
  // Retried: a click before the page has hydrated does nothing.
  await expect(async () => {
    await page.getByRole("button", { name: new RegExp(`^${field},`) }).click();
    await expect(page.getByRole("dialog")).toBeVisible({ timeout: 1_500 });
  }).toPass({ timeout: 15_000 });
  const typed = page.getByPlaceholder("YYYY-MM-DD");
  await typed.fill(iso);
  // Typing applies the date at once; Enter would submit the form, so close the popup instead.
  await typed.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
}

/** Requests a full-day leave on the dashboard's form and waits until it shows in "Your requests". */
export async function requestLeave(page: Page, from: string, to: string, note: string): Promise<void> {
  await page.goto("/");
  await pickDate(page, "From", from);
  await pickDate(page, "To", to);
  await page.getByLabel(/Note/).fill(note);
  await page.getByRole("button", { name: "Request time off" }).last().click();
  // The form answers in place; the request list is the record that it was saved.
  await expect(async () => {
    await page.goto("/requests");
    await expect(page.getByText(note)).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000, intervals: [1_000] });
}
