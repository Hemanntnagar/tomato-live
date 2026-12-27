import {
  api,
  base,
  place,
  payment,
  offers,
  accept,
  status,
  ping,
  sleep,
} from "./client.js";
import assert from "node:assert/strict";
const near = { lat: 10 + Math.random() * 20, lng: 73 + Math.random() * 5 };
const {
  riders: [a, b],
  customers: [c, x],
  restaurants: [k],
} = await api("eval/actors", null, {
  near,
  riders: 2,
  restaurants: 1,
  customers: 2,
  rider_capacity: 1,
});
console.log("actors OK");
const o = await place(c, k, { lat: near.lat + 0.02, lng: near.lng }, "test");
assert.equal(
  (await place(c, k, { lat: near.lat + 0.02, lng: near.lng }, "test")).id,
  o.id,
);
await assert.rejects(api("orders/" + o.id, x), { status: 403 });
await assert.rejects(status(o, k, "ACCEPTED"), { status: 409 });
const bad = payment(o);
bad[2].data.amount++;
await assert.rejects(api(...bad), { status: 401 });
const paid = payment(o);
await api(...paid);
await assert.rejects(api(...paid), { status: 409 });
await status(o, k, "ACCEPTED");
console.log("payment, auth and idempotency OK");
const move = (r, d) => ping(r, { ...near, lat: near.lat + d });
await move(a, 0.001);
await move(b, 0.005);
const start = Date.now();
await status(o, k, "READY", "offer");
async function waitOffer(r) {
  for (let i = 0; i < 24; i++) {
    const f = (await offers(r)).find((f) => f.order_id === o.id);
    if (f) return f;
    await sleep(600);
  }
  throw Error("Missing offer");
}
const f = await waitOffer(a);
console.log(
  "nearest rider offered after",
  Date.now() - start,
  "ms including network",
);
let rider = a,
  offer = f;
if (process.argv.includes("--expiry")) {
  const timer = setInterval(
    () => Promise.all([move(a, 0.001), move(b, 0.005)]),
    5000,
  );
  try {
    await sleep(30500);
    await assert.rejects(accept(a, f), { status: 409 });
    rider = b;
    offer = await waitOffer(b);
    console.log("expiry and rotation OK");
  } finally {
    clearInterval(timer);
  }
}
const attempts = await Promise.allSettled(
  Array.from({ length: 8 }, () => accept(rider, offer)),
);
assert.equal(attempts.filter((x) => x.status === "fulfilled").length, 1);
console.log("parallel acceptance OK");
const track = await fetch(base + "/api/orders/" + o.id + "/track", {
  headers: { Authorization: "Bearer " + c.token },
  signal: AbortSignal.timeout(30000),
});
assert.equal(track.status, 200);
const reader = track.body.pipeThrough(new TextDecoderStream()).getReader();
let buffer = "";
async function next(predicate) {
  while (true) {
    while (!buffer.includes("\n\n")) {
      const { value, done } = await reader.read();
      assert(!done);
      buffer += value;
    }
    const i = buffer.indexOf("\n\n"),
      frame = buffer.slice(0, i);
    buffer = buffer.slice(i + 2);
    if (!frame.startsWith("data: ")) continue;
    const data = JSON.parse(frame.slice(6));
    if (predicate(data)) return data;
  }
}
await next((d) => d.status === "READY");
await status(o, rider, "PICKED_UP");
const before = await next((d) => d.status === "PICKED_UP");
await move(rider, 0.015);
const after = await next((d) => d.eta_seconds < before.eta_seconds);
console.log("live ETA", before.eta_seconds, after.eta_seconds);
assert.equal(
  (await api("support/ask", c, { order_id: o.id, question: "Why is it late?" }))
    .delay_reason,
  "in_transit",
);
await status(o, rider, "DELIVERED");
await next((d) => d.status === "DELIVERED");
await reader.cancel();
assert.equal((await api("orders/" + o.id, c)).status, "DELIVERED");
const cancel = await place(c, k, near);
await status(cancel, c, "CANCELLED");
console.log("tracking, support, delivery, cancellation OK");
