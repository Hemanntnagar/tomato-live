import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1280, 390]) {
    const p = await browser.newPage({ viewport: { width, height: 900 } });
    p.on("pageerror", console.error);
    p.on("response", (r) => console.log(r.status(), r.url()));
    p.on("console", (m) => console.log(m.text()));
    p.on("requestfailed", (r) => console.log(r.failure()));
    await p.goto(process.env.BASE_URL || "http://127.0.0.1:3100");
    await p
      .getByText("Live updates", { exact: false })
      .waitFor({ timeout: 10000 });
    await p.getByText("Where is my order?").click();
    await p.getByText(/Order status is PICKED_UP/).waitFor({ timeout: 5000 });
    assert(await p.evaluate(() => document.body.scrollWidth <= innerWidth));
    console.log(width, await p.locator("#eta").textContent());
    await p.close();
  }
} finally {
  await browser.close();
}
