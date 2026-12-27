import { followOrder } from "./public/tracking-client.js";
import assert from "node:assert/strict";
import {
  api,
  base,
  place,
  payment,
  status,
  offers,
  accept,
  ping,
  sleep,
} from "./client.js";

const rounds = Number(process.argv[2] ?? 12);
assert(
  Number.isInteger(rounds) &&
    rounds >= 2 &&
    (rounds <= 30 || [120, 360].includes(rounds)),
);
const cycles = Math.floor(rounds / 48);
const renewalGaps = Array.from({ length: cycles }, () => []);
const started = performance.now();
const log = (...args) =>
  console.log(((performance.now() - started) / 1000).toFixed(2) + "s", ...args);
const near = { lat: 14 + Math.random() * 4, lng: 75 + Math.random() * 4 };
const {
  customers,
  riders,
  restaurants: [k],
} = await api("eval/actors", null, {
  near,
  riders: 100,
  customers: 300,
  restaurants: 1,
  rider_capacity: 3,
});
assert.equal(new Set(customers.map((c) => c.id)).size, 300);
assert.equal(new Set(riders.map((r) => r.id)).size, 100);
const jobs = new Map(),
  coordinates = new Map(),
  controller = new AbortController();
const streams = [],
  latencies = [];
let failure,
  opened = 0,
  closed = 0,
  ending = false;
async function pool(items, work, width = 32) {
  let i = 0,
    err;
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (!err && i < items.length) {
        const j = i++;
        try {
          await work(items[j], j);
        } catch (e) {
          err ??= e;
        }
      }
    }),
  );
  if (err) throw err;
}
async function until(check, ms, label) {
  const end = performance.now() + ms;
  while (!check()) {
    if (failure) throw failure;
    if (performance.now() > end)
      throw Error(
        "Timeout: " + label + " (" + opened + " opened, " + closed + " closed)",
      );
    await sleep(25);
  }
  if (failure) throw failure;
}
const positions = (r, i, n) => ({
  lat: near.lat + i * 0.00001 + n * 0.00025,
  lng: near.lng,
});
async function move(n) {
  await pool(
    riders,
    async (r, i) => {
      const p = positions(r, i, n);
      const sample = { ...p, n, start: performance.now() };
      coordinates.get(r.id).push(sample);
      const reply = await ping(r, p);
      sample.seen = reply.seen;
    },
    25,
  );
}
function frame(job, d) {
  const received = performance.now();
  assert.equal(d.id, job.id);
  assert.equal(d.customer_id, job.customer.id);
  assert.equal(d.rider_id, job.rider.id);
  assert.equal(d.delivery_location.lat, job.drop.lat);
  if (d.status === "DELIVERED") {
    assert.equal(job.updates.length, rounds + 1);
    assert.equal(d.eta_seconds, 0);
    assert.equal(d.location, null);
    job.finished = true;
    return;
  }
  assert.equal(d.status, "PICKED_UP");
  assert(d.location?.online);
  const sample = coordinates
    .get(job.rider.id)
    .find((p) => p.lat === d.location.lat && p.lng === d.location.lng);
  assert(sample, "Unexpected position");
  // Along one meridian, distance equals latitude delta in radians times Earth radius.
  const expected = Math.ceil(
    (((job.drop.lat - sample.lat) * Math.PI) / 180) * 6371 * 225,
  );
  assert.equal(d.eta_seconds, expected);
  assert.equal(d.eta_minutes, Math.ceil(expected / 60));
  const prev = job.updates.at(-1);
  if (prev?.n === sample.n) {
    assert.equal(
      d.location.seen,
      prev.seen,
      "Changed timestamp for repeated snapshot",
    );
    return; // heartbeat or initial snapshot after renewal
  }
  assert.equal(sample.n, job.updates.length, "Out-of-order or missed movement");
  if (prev) assert(d.eta_seconds < prev.eta);
  job.updates.push({
    n: sample.n,
    seen: d.location.seen,
    eta: d.eta_seconds,
    ms: received - sample.start,
  });
}
const gaps = [],
  lifetimes = [];
async function subscribe(job) {
  let endedAt;
  job.sessions = [];
  for await (const event of followOrder({
    base,
    id: job.id,
    token: job.customer.token,
    signal: controller.signal,
  })) {
    if (event.ended) {
      closed++;
      if (event.error) throw event.error;
      assert(
        event.duration >= 235000 && event.duration < 250000,
        "Unexpected SSE lifetime: " + event.duration,
      );
      lifetimes.push(event.duration);
      endedAt = performance.now();
      continue;
    }
    if (event.first) {
      opened++;
      if (endedAt !== undefined) {
        const gap = performance.now() - endedAt;
        gaps.push(gap);
        const renewal = job.sessions.length;
        assert(renewal <= cycles, "Extra reconnect");
        const group = renewalGaps[renewal - 1];
        group.push(gap);
        if (group.length === 300)
          log(
            "Renewal",
            renewal,
            "complete for all 300 customers; gap ms",
            stats(group),
          );
        assert(gap < 5000, "Slow reconnect: " + gap);
        endedAt = undefined;
      }
      job.sessions.push(0);
    }
    const before = job.updates.length;
    frame(job, event.data);
    if (before > 0 && job.updates.length > before)
      job.sessions[job.sessions.length - 1]++;
  }
  if (!ending) throw Error("Stream stopped");
}
function stats(times) {
  const sorted = [...times].sort((a, b) => a - b);
  const at = (q) => Math.round(sorted[Math.ceil(q * sorted.length) - 1]);
  return { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
}
let passed = false;
try {
  log("Starting", base, "300 customers, 100 riders, 3 slots per rider");
  await pool(customers, async (customer, i) => {
    // Stay north of even the furthest rider for the entire route.
    const drop = {
      lat: near.lat + Math.max(0.035, rounds * 0.00025 + 0.005) + i * 0.00002,
      lng: near.lng,
    };
    const o = await place(customer, k, drop);
    jobs.set(o.id, { ...o, customer, drop, updates: [] });
    await api(...payment(o));
    await status(o, k, "ACCEPTED");
  });
  const list = [...jobs.values()];
  assert.equal(list.length, 300);
  for (const r of riders) coordinates.set(r.id, []);
  await move(0);
  await pool(list, (j) => status(j, k, "READY", "offer"));
  const deadline = Date.now() + 26000;
  while (list.some((j) => !j.rider)) {
    assert(
      Date.now() < deadline,
      "Dispatch timeout: " + list.filter((j) => j.rider).length + " assigned",
    );
    await sleep(300);
    await pool(riders, async (r) => {
      for (const f of await offers(r)) {
        const job = jobs.get(f.order_id);
        if (!job) continue;
        assert(!job.rider);
        const o = await accept(r, f);
        assert.equal(o.id, job.id);
        assert.equal(o.rider_id, r.id);
        job.rider = r;
      }
    });
  }
  for (const r of riders)
    assert.equal(list.filter((j) => j.rider.id === r.id).length, 3);
  await pool(list, (j) => status(j, j.rider, "PICKED_UP"));
  log("300 assigned and picked up");
  const denied = await fetch(base + "/api/orders/" + list[0].id + "/track", {
    headers: { Authorization: "Bearer " + list[1].customer.token },
    signal: AbortSignal.timeout(8000),
  });
  assert.equal(denied.status, 403);
  await denied.body.cancel();
  await pool(
    list,
    async (j) => {
      streams.push(
        subscribe(j).catch((e) => {
          if (!ending) failure ??= e;
        }),
      );
      await until(() => j.updates.length === 1, 15000, "first snapshot");
    },
    25,
  );
  assert.equal(opened, 300);
  assert.equal(closed, 0);
  const connected = performance.now();
  log(
    "300 simultaneous SSE streams with initial snapshots; cross-customer request denied",
  );
  for (let n = 1; n <= rounds; n++) {
    await sleep(Math.max(0, connected + n * 5000 - performance.now()));
    if (failure) throw failure;
    await move(n);
    await until(
      () => list.every((j) => j.updates.length > n),
      5000,
      "movement " + n,
    );
    const times = list.map((j) => {
      const u = j.updates[n];
      assert.equal(u.seen, coordinates.get(j.rider.id)[n].seen);
      return u.ms;
    });
    latencies.push(...times);
    // Check per-session duration at EOF. Renewal gaps accumulate over
    // seven cycles, so measure each individually instead of assuming aligned clocks.
    if (n % 48 === 3 && n > 48) {
      const cycle = Math.floor(n / 48);
      assert.equal(
        renewalGaps[cycle - 1].length,
        300,
        "Incomplete renewal " + cycle,
      );
    }
    log("Round", n, "received", times.length, "ping-to-frame ms", stats(times));
    assert(
      Math.max(...times) < 5000,
      "Update arrived after the five-second ping interval",
    );
  }
  const concurrentSeconds = (performance.now() - connected) / 1000;
  await pool(list, (j) => status(j, j.rider, "DELIVERED"));
  await until(() => list.every((j) => j.finished), 8000, "delivery frames");
  assert(concurrentSeconds >= rounds * 5, "Run ended early");
  assert.equal(latencies.length, rounds * list.length);
  assert.equal(gaps.length, cycles * list.length);
  assert.equal(opened, 300 * (cycles + 1));
  assert.equal(closed, 300 * cycles);
  for (const j of list) {
    assert.equal(j.sessions.length, cycles + 1);
    assert(
      j.sessions.every((n) => n > 0),
      "Missing movement in a subscription",
    );
  }
  log(
    JSON.stringify({
      customers: list.length,
      riders: riders.length,
      rounds,
      movementPings: riders.length * rounds,
      streams: opened,
      renewals: closed,
      reconnectMs: gaps.length ? stats(gaps) : undefined,
      lifetimeMs: lifetimes.length ? stats(lifetimes) : undefined,
      unexpectedCloses: closed - 300 * cycles,
      concurrentSeconds,
      locationAndEtaUpdates: latencies.length,
      deliveryFrames: list.length,
      latencyMs: stats(latencies),
    }),
  );
  passed = true;
} finally {
  ending = true;
  controller.abort();
  await Promise.allSettled(streams);
  if (!passed) {
    log(
      "Received",
      [...jobs.values()].reduce((s, j) => s + j.updates.length, 0),
      "snapshots. Cleaning up only this run.",
    );
    let remaining = [...jobs.values()];
    for (const delay of [0, 2000, 5000, 10000]) {
      if (!remaining.length) break;
      await sleep(delay);
      const failed = [];
      await pool(remaining, async (j) => {
        try {
          const o = await api("orders/" + j.id, j.customer);
          if (o.status === "PICKED_UP") await status(o, j.rider, "DELIVERED");
          else if (!["CANCELLED", "DELIVERED"].includes(o.status))
            await status(o, k, "CANCELLED");
        } catch (e) {
          failed.push(j);
        }
      });
      remaining = failed;
    }
    for (const j of remaining) console.error("Cleanup failed", j.id);
    log("Cleanup errors", remaining.length);
  }
}
