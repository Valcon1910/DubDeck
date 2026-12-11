// Site check steps: the Downloader page (maintenance view for non-admins).
export default async (page, shot, site) => {
  await page.goto(`${site}/#/downloader`, { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  await shot("downloader");
};
