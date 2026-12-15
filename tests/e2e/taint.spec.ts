import { expect, test } from "./fixtures";

test("the signed-in user object cannot be passed whole to a Client Component", async ({ page, people, signIn }) => {
  await signIn(page, people.employee);

  // One field of the user crosses the boundary fine.
  await page.goto("/taint-probe");
  await expect(page.getByText("Hello Eli")).toBeVisible();

  // The whole object is refused by React's taint check: the page does not render it.
  const res = await page.goto("/taint-probe?whole=1");
  await expect(page.getByText("Hello Eli")).toHaveCount(0);
  // (The server log names the reason: "Do not pass the whole signed-in user to a Client Component".)
  await expect(page.getByText("This page couldn’t load")).toBeVisible();
  expect(res?.status()).toBeLessThan(600);
});
