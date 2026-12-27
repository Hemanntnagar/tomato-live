import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { launch } from "./fixture.js";
const server = await launch();
const { base } = server;
process.env.BASE_URL = base;
const { api } = await import("./client.js");
let browser;
try {
  browser = await chromium.launch({ channel: "chrome" });
  for (const width of [1360, 390, 320, 768, 900, 1600]) {
    const p = await browser.newPage({
      viewport: { width, height: width === 1360 ? 800 : 960 },
    });
    p.setDefaultTimeout(12000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(base);
    await p.evaluate(() => {
      new PerformanceObserver(
        (list) => (window.lcp = list.getEntries().at(-1).startTime),
      ).observe({ type: "largest-contentful-paint", buffered: true });
    });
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
    await p.locator("#question").fill("Can you refund this?");
    await p.keyboard.press("Enter");
    await p.getByText(/I can only check/).waitFor();
    await p.keyboard.press("Escape");
    assert(
      await p.locator("#help").evaluate((el) => document.activeElement === el),
    );
    console.log("LCP ms", await p.evaluate(() => window.lcp));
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
      await p.locator("#form button").click();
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
    await p.goto(base + "/docs");
    await p.locator(".opblock").first().waitFor();
    assert(
      await p.evaluate(() => document.body.scrollWidth <= innerWidth),
      "Docs overflow " + width,
    );
    await p.locator("nav a").click();
    await p.locator("#rider").waitFor();
    assert.deepEqual(errors, []);
    console.log(width, "passed");
    await p.close();
  }
  const privateServer = await launch(false);
  try {
    const p = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await p.goto(privateServer.base);
    await p.locator("#begin").click();
    await p.locator("[name=order]").fill("test");
    await p.locator("[name=token]").fill("invalid");
    await p.locator("#form button").click();
    await p.getByText(/Check your token/).waitFor();
    await p.keyboard.press("Escape");
    await p.locator("#begin").click();
    assert.equal(await p.locator("[name=token]").inputValue(), "");
    console.log("Private startup passed");
  } finally {
    await privateServer.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
