import {
  api,
  place,
  payment,
  ping,
  offers,
  accept,
  status,
  sleep,
} from "./client.js";
import assert from "node:assert/strict";
const count = Number(process.argv[2] || 200),
  near = { lat: 12.97, lng: 77.59 };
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
const move = () =>
  Promise.all(
    riders.map((r) =>
      ping(r, {
        lat: near.lat + Math.random() * 0.01,
        lng: near.lng + Math.random() * 0.01,
      }),
    ),
  );
await move();
const timer = setInterval(move, 5000),
  start = Date.now();
try {
  const ids = new Set(),
    done = new Set();
  for (let i = 0; i < count; i += 25)
    await Promise.all(
      Array.from({ length: Math.min(25, count - i) }, async () => {
        const o = await place(c, k, { lat: 12.98, lng: 77.6 });
        ids.add(o.id);
        await api(...payment(o));
        await status(o, k, "ACCEPTED");
        await status(o, k, "READY");
      }),
    );
  while (done.size < count) {
    assert(Date.now() - start < 120000, "Timeout");
    await sleep(400);
    const batches = await Promise.all(
      riders.map(async (r) => {
        const fs = (await offers(r)).filter((f) => ids.has(f.order_id));
        assert(fs.length <= r.capacity);
        return Promise.all(
          fs.map(async (f) => {
            const o = await accept(r, f);
            assert.equal(o.rider_id, r.id);
            assert(!done.has(o.id));
            done.add(o.id);
            return { o, r };
          }),
        );
      }),
    );
    await Promise.all(
      batches.flat().map(async ({ o, r }) => {
        await status(o, r, "PICKED_UP");
        await status(o, r, "DELIVERED");
      }),
    );
  }
  console.log(
    done.size,
    "unique deliveries in",
    (Date.now() - start) / 1000,
    "seconds",
  );
} finally {
  clearInterval(timer);
}
