// Site check steps: hide the side menu and screenshot the top bar, then show it again.
export default async (page, shot, site) => {
  await page.goto(`${site}/#/`, { waitUntil: "networkidle" });
  await page.locator(".vx-side-hide").first().click().catch(() => {});
  await page.waitForTimeout(1200);
  await shot("side-hidden");
  await page.getByRole("button", { name: "Show side menu" }).click().catch(() => {});
  await page.waitForTimeout(800);
};
