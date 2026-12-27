import {
  api,
  base,
  place,
  payment,
  ping,
  offers,
  accept,
  status as transition,
  sleep,
} from "./client.js";
import assert from "node:assert/strict";
const count = Number(process.argv[2] || 200);
assert(Number.isSafeInteger(count) && count > 0);
const near = { lat: 12 + Math.random() * 4, lng: 74 + Math.random() * 5 };
const {
  riders,
  restaurants: [k],
  customers: [c],
} = await api("eval/actors", null, {
  riders: 100,
  restaurants: 1,
  customers: 1,
  near,
  rider_capacity: 2,
});
assert.equal(riders.length, 100);
// Only retry transport failures. Check the authoritative order before
// repeating a mutation whose response might have been lost.
let retries = 0;
async function attempt(send, inspect) {
  for (let i = 0; ; i++) {
    try {
      return await send();
    } catch (e) {
      if (i === 2 || !(e.name === "TimeoutError" || e.cause?.code)) throw e;
      retries++;
      console.warn("Transport failure", e.cause?.code || e.name);
      if (inspect) {
        const result = await inspect();
        if (result) return result;
      }
    }
  }
}
const read = (id) => attempt(() => api("orders/" + id, c));
const status = (o, u, target) =>
  attempt(
    () => transition(o, u, target),
    async () => {
      const current = await read(o.id);
      return current.status === target && current;
    },
  );
const orders = new Map(),
  assignments = new Map(),
  delivered = new Set(),
  used = new Set();
const positions = new Map(
  riders.map((r) => [
    r.id,
    {
      lat: near.lat + Math.random() * 0.01,
      lng: near.lng + Math.random() * 0.01,
    },
  ]),
);
// Bound network concurrency and drain in-flight calls before any cleanup.
async function pool(items, fn, width = 36) {
  let next = 0,
    failure;
  const out = [];
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (!failure && next < items.length) {
        const i = next++;
        try {
          out[i] = await fn(items[i]);
        } catch (e) {
          failure ??= e;
        }
      }
    }),
  );
  if (failure) throw failure;
  return out;
}
let pings = 0,
  pingFailure,
  inFlight,
  peak = 0;
async function move() {
  await pool(
    riders,
    async (r) => {
      const p = positions.get(r.id);
      p.lat += 0.00015;
      p.lng += 0.0001;
      await attempt(() => ping(r, p));
      pings++;
    },
    20,
  );
}
await move();
const start = Date.now(),
  elapsed = () => (Date.now() - start) / 1000;
const timer = setInterval(() => {
  if (!inFlight)
    inFlight = move()
      .catch((e) => {
        pingFailure = e;
      })
      .finally(() => {
        inFlight = null;
      });
}, 5000);
const log = (...args) => console.log(elapsed() + "s", ...args);
async function track(o) {
  const response = await fetch(base + "/api/orders/" + o.id + "/track", {
    headers: { Authorization: "Bearer " + c.token },
    signal: AbortSignal.timeout(25000),
  });
  assert.equal(response.status, 200);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  async function next(match) {
    while (true) {
      while (!buf.includes("\n\n")) {
        const { done, value } = await reader.read();
        assert(!done, "SSE disconnected");
        buf += value;
      }
      const end = buf.indexOf("\n\n"),
        frame = buf.slice(0, end);
      buf = buf.slice(end + 2);
      if (!frame.startsWith("data: ")) continue;
      const data = JSON.parse(frame.slice(6));
      assert.equal(data.id, o.id);
      assert.equal(data.rider_id, o.rider_id);
      if (match(data)) return data;
    }
  }
  try {
    const first = await next((d) => d.status === "PICKED_UP");
    const second = await next(
      (d) =>
        d.location?.seen > first.location.seen &&
        d.eta_seconds !== first.eta_seconds,
    );
    assert(second.location.online && second.eta_seconds > 0);
    log(
      "SSE movement and ETA (seconds)",
      first.eta_seconds,
      second.eta_seconds,
    );
    return async () => {
      try {
        await next((d) => d.status === "DELIVERED" && d.eta_seconds === 0);
      } finally {
        await reader.cancel();
      }
    };
  } catch (e) {
    await reader.cancel();
    throw e;
  }
}
let complete = false;
try {
  log(base, count, "orders", riders.length, "riders");
  await pool(Array.from({ length: count }), async () => {
    const key = crypto.randomUUID();
    const o = await attempt(() =>
      place(c, k, { lat: near.lat + 0.02, lng: near.lng + 0.02 }, key),
    );
    assert(!orders.has(o.id));
    orders.set(o.id, o);
    const event = payment(o);
    await attempt(
      () => api(...event),
      async () => (await read(o.id)).paid,
    );
    await status(o, k, "ACCEPTED");
  });
  log("Paid and accepted", orders.size);
  await pool([...orders.values()], async (o) => {
    const ready = await status(o, k, "READY", "offer");
    assert.equal(ready.status, "READY");
  });
  log("READY", orders.size);
  let sampled = false;
  while (delivered.size < count) {
    assert(elapsed() < 120, "Exceeded 120 seconds");
    if (pingFailure) throw pingFailure;
    const wave = (
      await pool(riders, async (r) => {
        const fs = (await attempt(() => offers(r))).filter((f) =>
          orders.has(f.order_id),
        );
        assert(fs.length <= r.capacity, "Excess offers");
        return fs.map((f) => ({ f, r }));
      })
    ).flat();
    if (!wave.length) {
      await sleep(500);
      continue;
    }
    const loads = new Map();
    const active = await pool(wave, async ({ f, r }) => {
      const o = await attempt(
        () => accept(r, f),
        async () => {
          const current = await read(f.order_id);
          return current.rider_id && current;
        },
      );
      assert.equal(o.id, f.order_id);
      assert.equal(o.rider_id, r.id);
      assert(!assignments.has(o.id), "Duplicate assignment");
      assignments.set(o.id, r);
      used.add(r.id);
      const load = (loads.get(r.id) || 0) + 1;
      loads.set(r.id, load);
      peak = Math.max(peak, load);
      assert(load <= r.capacity, "Capacity exceeded");
      return { o, r };
    });
    log("Active", active.length, "peak rider load", peak);
    await pool(active, ({ o, r }) => status(o, r, "PICKED_UP"));
    const finish = sampled ? null : await track(active[0].o);
    sampled = true;
    await pool(active, async ({ o, r }) => {
      const done = await status(o, r, "DELIVERED");
      assert.equal(done.status, "DELIVERED");
      delivered.add(o.id);
    });
    if (finish) await finish();
    log("Delivered", delivered.size);
  }
  const duration = elapsed();
  clearInterval(timer);
  await inFlight;
  if (pingFailure) throw pingFailure;
  await pool([...orders.keys()], async (id) => {
    const o = await read(id);
    assert.equal(o.status, "DELIVERED");
    assert.equal(o.rider_id, assignments.get(id).id);
    assert(o.paid);
  });
  assert.equal(assignments.size, count);
  assert(duration <= 120, "Exceeded 120 seconds");
  complete = true;
  log(
    JSON.stringify({
      uniqueDeliveries: delivered.size,
      ridersUsed: used.size,
      peakLoad: peak,
      pings,
      retries,
      deliverySeconds: duration,
      verified: orders.size,
    }),
  );
} finally {
  clearInterval(timer);
  await inFlight;
  if (!complete) {
    const unfinished = [...orders.values()].filter((o) => !delivered.has(o.id));
    log("Cleaning up test orders", unfinished.length);
    await pool(unfinished, async (o) => {
      try {
        const state = await read(o.id);
        if (state.status === "PICKED_UP")
          await status(o, assignments.get(o.id), "DELIVERED");
        else if (!["DELIVERED", "CANCELLED"].includes(state.status))
          await status(o, k, "CANCELLED");
      } catch (e) {
        console.error("Cleanup failed", o.id, e.message);
      }
    });
  }
}
