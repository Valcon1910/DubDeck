// Site check steps: the Admin maintenance tab, and a chat's header (call button).
export default async (page, shot, site) => {
  await page.goto(`${site}/#/manage`, { waitUntil: "networkidle" });
  await page.getByRole("tab", { name: "Maintenance" }).click().catch(() => {});
  await page.waitForTimeout(2500);
  await shot("maintenance");
  await page.goto(`${site}/#/chat`, { waitUntil: "networkidle" });
  await page.waitForTimeout(3000);
  const first = page.locator("a.vx-chat-item").first();
  if (await first.count()) { await first.click(); await page.waitForTimeout(2500); await shot("chat-open"); }
};
