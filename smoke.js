import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { api, base } from "./client.js";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1360, 390, 320, 900]) {
    const p = await browser.newPage({
      viewport: { width, height: width === 1360 ? 800 : 960 },
    });
    p.setDefaultTimeout(12000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(base);
    await p
      .getByText("Live updates", { exact: false })
      .waitFor({ state: "attached" });
    await p.locator("#rider").waitFor();
    await p.locator("#play").click();
    assert.equal(await p.locator("#play").textContent(), "Resume demo");
    await p.locator("#plus").click();
    assert(await p.locator("#minus").isEnabled());
    await p.locator("#center").click();
    assert(await p.locator("#minus").isDisabled());
    await p.locator("#help").click();
    await p.getByText("Where is my order?").click();
    await p.getByText(/Order status is PICKED_UP/).waitFor();
    await p.keyboard.press("Escape");
    assert(await p.evaluate(() => document.body.scrollWidth <= innerWidth));
    if (process.env.SCREEN_DIR)
      await p.screenshot({
        path: process.env.SCREEN_DIR + "/" + width + ".png",
        fullPage: true,
      });
    if (width === 1360 || width === 390) {
      const s = await api("eval/trip", null, {});
      await p.locator("#track").click();
      await p.locator("[name=order]").fill(s.id);
      await p.locator("[name=token]").fill(s.token);
      await p.locator("form button").click();
      await p.locator("#controls").waitFor({ state: "hidden" });
      await p.locator(".live.on").waitFor();
      await api(
        "riders/" + s.rider + "/location",
        { token: s.riderToken },
        { lat: 12.975, lng: 77.602 },
      );
      await p.getByText("12.9750, 77.6020").waitFor();
      await api(
        "orders/" + s.id + "/status",
        { token: s.riderToken },
        { status: "DELIVERED" },
      );
      await p.locator("#eta").filter({ hasText: "Delivered" }).waitFor();
      assert(await p.locator("#rider").isHidden());
    }
    assert.deepEqual(errors, []);
    console.log(width, "passed");
    await p.close();
  }
} finally {
  await browser.close();
}
