import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { once } from "node:events";
process.env.BASE_URL = "http://127.0.0.1:3198";
const { api, place, payment, ping, offers, accept, status, sleep, base } =
  await import("./client.js");
test("parallel creation, payment gate, exclusive acceptance, SSE and capacity release", async (t) => {
  const dir = mkdtempSync(tmpdir() + "/tomato-");
  const child = spawn(process.execPath, ["server.js"], {
    env: {
      ...process.env,
      DB_PATH: dir + "/test.sqlite",
      JWT_SECRET: randomUUID(),
      WEBHOOK_SECRET: process.env.WEBHOOK_SECRET || "whsec_aiopen_r2_test",
      EVAL_ENABLED: "true",
      PORT: "3198",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  });
  await once(child.stdout, "data");
  const near = { lat: 20, lng: 20 };
  const {
    riders: [r],
    restaurants: [k],
    customers: [c, x],
  } = await api("eval/actors", null, {
    near,
    riders: 1,
    restaurants: 1,
    customers: 2,
    rider_capacity: 1,
  });
  const list = await Promise.all(
    Array.from({ length: 12 }, () => place(c, k, near, "key")),
  );
  const o = list[0];
  assert(list.every((a) => a.id === o.id));
  await assert.rejects(api("orders/" + o.id, x), { status: 403 });
  await assert.rejects(status(o, k, "ACCEPTED"), { status: 409 });
  await assert.rejects(api(...payment(o, 1000)), { status: 401 });
  const fake = payment(o);
  fake[2].data.amount++;
  await assert.rejects(api(...fake), { status: 401 });
  for (const a of [o, await place(c, k, near)]) {
    const p = payment(a);
    await api(...p);
    await assert.rejects(api(...p), { status: 409 });
    await status(a, k, "ACCEPTED");
    await status(a, k, "READY");
  }
  await sleep(350);
  const fs = await offers(r);
  assert.equal(fs.length, 1);
  const results = await Promise.allSettled(
    Array.from({ length: 20 }, () => accept(r, fs[0])),
  );
  assert.equal(results.filter((a) => a.status === "fulfilled").length, 1);
  const id = fs[0].order_id;
  // Interleave two subscribers on the same order with an unrelated customer.
  const other = await place(x, k, { lat: 20.02, lng: 20 });
  const open = (id, user) =>
    fetch(base + "/api/orders/" + id + "/track", {
      headers: { Authorization: "Bearer " + user.token },
      signal: AbortSignal.timeout(5000),
    });
  const forbidden = await open(id, x);
  assert.equal(forbidden.status, 403);
  await forbidden.body.cancel();
  await Promise.all(
    [
      [id, c],
      [other.id, x],
      [id, c],
    ].map(async ([orderId, user]) => {
      const res = await open(orderId, user);
      assert.equal(res.status, 200);
      const reader = res.body.getReader();
      try {
        const frame = JSON.parse(
          new TextDecoder().decode((await reader.read()).value).slice(6),
        );
        assert.deepEqual(frame, await api("orders/" + orderId, user));
      } finally {
        await reader.cancel();
      }
    }),
  );
  const stream = await fetch(base + "/api/orders/" + id + "/track", {
    headers: { Authorization: "Bearer " + c.token },
    signal: AbortSignal.timeout(4000),
  });
  const reader = stream.body.getReader();
  const read = async () =>
    JSON.parse(new TextDecoder().decode((await reader.read()).value).slice(6));
  assert.equal((await read()).status, "READY");
  await ping(r, { lat: 20.01, lng: 20 });
  assert((await read()).eta_seconds > 120);
  await reader.cancel();
  assert.equal(
    (await api("support/ask", c, { question: "why is it late?", order_id: id }))
      .delay_reason,
    "pickup",
  );
  await status({ id }, r, "PICKED_UP");
  await status({ id }, r, "DELIVERED");
  await sleep(1200);
  assert.equal((await offers(r)).length, 1);
});
