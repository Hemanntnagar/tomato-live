import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { launch } from "./fixture.js";

test("automatic dispatch and live delivery", { timeout: 20000 }, async (t) => {
  const key = randomUUID();
  const server = await launch(true, key);
  t.after(server.close);
  process.env.BASE_URL = server.base;
  process.env.WEBHOOK_SECRET = key;
  const { api, place, status, payment, ping, sleep } =
    await import("./client.js");
  const near = { lat: 12.97, lng: 77.59 };
  const {
    customers: [c],
    restaurants: [k],
    riders: [a, b],
  } = await api("eval/actors", null, {
    near,
    riders: 2,
    customers: 1,
    restaurants: 1,
    rider_capacity: 1,
  });
  await ping(b, { ...near, lat: 12.98 });
  const drop = { ...near, lat: 12.99 };
  async function prepare() {
    const o = await place(c, k, drop);
    await api(...payment(o));
    await status(o, k, "ACCEPTED");
    return o;
  }
  const [first, ...others] = await Promise.all(
    Array.from({ length: 3 }, prepare),
  );
  const get = (o) => api("orders/" + o.id, c);
  async function assigned(o) {
    const start = performance.now();
    while (performance.now() - start < 3000) {
      const data = await get(o);
      if (data.rider_id) {
        console.log(
          "Observed assignment after",
          Math.round(performance.now() - start),
          "ms of polling",
        );
        return data.rider_id;
      }
      await sleep(30);
    }
    assert.fail("No assignment within 3 seconds");
  }
  await status(first, k, "READY");
  assert.equal(await assigned(first), a.id);
  console.log(
    "Nearest rider A assigned. Racing two READY orders for B's last slot.",
  );
  await Promise.all(others.map((o) => status(o, k, "READY")));
  const active = (r) =>
    api("riders/" + r.id + "/orders", r).then((d) => d.orders);
  for (let i = 0; i < 60 && !(await active(b)).length; i++) await sleep(40);
  const states = await Promise.all(others.map(get));
  assert.equal(states.filter((o) => o.rider_id === b.id).length, 1);
  const waiting = states.find((o) => o.rider_id === null);
  assert(waiting);
  assert.deepEqual(await active(a), [{ id: first.id, status: "READY" }]);
  await assert.rejects(status(first, b, "PICKED_UP"), { status: 403 });
  console.log("One waiting. Wrong rider pickup blocked (403).");
  await status(first, a, "PICKED_UP");
  const res = await fetch(server.base + "/api/orders/" + first.id + "/track", {
    headers: { Authorization: "Bearer " + c.token },
    signal: AbortSignal.timeout(6000),
  });
  assert.equal(res.status, 200);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  t.after(() => reader.cancel());
  let buf = "";
  async function frame(lat) {
    for (;;) {
      while (!buf.includes("\n\n")) {
        const { done, value } = await reader.read();
        assert(!done);
        buf += value;
      }
      const i = buf.indexOf("\n\n");
      const d = JSON.parse(buf.slice(6, i));
      buf = buf.slice(i + 2);
      if (d.location?.lat === lat) {
        console.log(
          "Customer SSE",
          d.status,
          lat ?? "(location hidden)",
          "ETA",
          d.eta_seconds,
          "seconds",
        );
        return d.eta_seconds;
      }
    }
  }
  const before = await frame(near.lat);
  await ping(a, { ...near, lat: 12.985 });
  assert((await frame(12.985)) < before);
  await ping(a, drop);
  await status(first, a, "DELIVERED");
  assert.equal(await frame(undefined), 0);
  assert.equal(await assigned(waiting), a.id);
  console.log("Released slot automatically filled by the waiting order.");
});
