// Site check steps: the Admin maintenance tab, then a real video call as the bot
// (fake camera/mic): open or start a chat with the owner, start a call, check it
// goes live through Cloudflare, try the controls, shrink, and leave.
import fs from "node:fs";

const owner = fs.readFileSync(new URL("../../web/src/vortex/admins.ts", import.meta.url), "utf8")
  .match(/OWNER_EMAILS = \[\s*"([^"]+)"/)?.[1];

export default async (page, shot, site) => {
  await page.goto(`${site}/#/manage`, { waitUntil: "networkidle" });
  await page.getByRole("tab", { name: "Maintenance" }).click().catch(() => {});
  await page.waitForTimeout(2500);
  await shot("maintenance");

  await page.goto(`${site}/#/chat`, { waitUntil: "networkidle" });
  await page.waitForTimeout(3000);
  // First visit shows a tour; skip it.
  await page.locator(".vx-tour").getByRole("button", { name: "Skip" }).click({ timeout: 3000 }).catch(() => {});
  if (!(await page.locator("a.vx-chat-item").count()) && owner) {
    await page.getByRole("button", { name: "New chat" }).click();
    await page.getByLabel("Search people").fill(owner.split("@")[0]);
    await page.waitForTimeout(800);
    await page.locator("button.vx-chat-person").first().click();
    await page.waitForTimeout(3000);
  }
  const first = page.locator("a.vx-chat-item").first();
  if (await first.count()) await first.click();
  await page.waitForTimeout(2500);
  await shot("chat-open");

  await page.getByRole("button", { name: "Start a video call" }).click();
  // Live = the "joining…" label is gone and no "Call problem" card.
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(1000);
    const text = await page.locator(".vx-call").first().innerText().catch(() => "");
    if (/Call problem/.test(text)) break;
    if (text && !/joining/.test(text)) break;
  }
  await page.waitForTimeout(2000);
  const callText = await page.locator(".vx-call").first().innerText().catch(() => "(no call window)");
  console.log(`CALL: ${/Call problem/.test(callText) ? "problem: " + callText.split("Call problem")[1]?.replace(/\s+/g, " ").replace(/Close$/, "") : /joining/.test(callText) ? "still joining after 30 s" : "live"}`);
  const stats = await page.evaluate(() => {
    const v = document.querySelector(".vx-call video");
    return v ? `my video ${v.videoWidth}x${v.videoHeight}, playing=${!v.paused}` : "no video element";
  });
  console.log(`CALL: ${stats}`);
  await shot("call-live");
  await page.getByRole("button", { name: "Mute" }).click().catch(() => {});
  await page.getByRole("button", { name: "Turn camera off" }).click().catch(() => {});
  await page.waitForTimeout(1000);
  await shot("call-muted-camera-off");
  await page.getByRole("button", { name: "Shrink the call" }).click().catch(() => {});
  await page.waitForTimeout(1000);
  await shot("call-small");
  await page.getByRole("button", { name: "Leave the call" }).click().catch(() => {});
  await page.waitForTimeout(1500);
  console.log(`CALL: after leave, call window ${await page.locator(".vx-call").count() ? "still there" : "closed"}`);
  await shot("after-leave");
};
