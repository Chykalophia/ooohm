import { expect, test } from "./fixtures";
import { requestLeave } from "./helpers";

test("an employee requests time off, sees it waiting, and cancels it", async ({ page, people, signIn }) => {
  await signIn(page, people.employee);
  await requestLeave(page, "2026-12-21", "2026-12-22", "Winter break");

  await page.goto("/requests");
  await expect(page.getByText("Winter break")).toBeVisible();

  await page.getByRole("button", { name: /Cancel request/ }).first().click();
  await page.getByRole("button", { name: /Undo/ }).waitFor();
  // The cancel is sent when the 20-second undo window ends.
  await expect(async () => {
    await page.reload();
    await expect(page.getByText("Waiting for approval")).toHaveCount(0, { timeout: 1_000 });
  }).toPass({ timeout: 45_000, intervals: [3_000] });
  await expect(page.getByText("Cancelled")).toBeVisible();
});
