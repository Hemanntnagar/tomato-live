import { transient } from "./reconnect.js";
import { actor, all } from "./database.js";
export async function snapshot(o) {
  return formatSnapshot(
    o,
    o.rider_id && (await actor(o.rider_id)),
    await actor(o.restaurant_id),
  );
}

function formatSnapshot(o, r, restaurant) {
  const { ikey, fingerprint, lat, lng, ...data } = o;
  const active = ["READY", "PICKED_UP"].includes(o.status);
  const location =
    r && active
      ? {
          lat: r.lat,
          lng: r.lng,
          seen: r.seen,
          online: r.seen > Date.now() - 60000,
        }
      : null;
  const km =
    o.status === "PICKED_UP"
      ? distance(r, o)
      : distance(restaurant, o) + (r ? distance(r, restaurant) : 0);
  const eta_seconds =
    o.status === "DELIVERED"
      ? 0
      : !location?.online
        ? null
        : Math.ceil(km * 225) + (o.status === "READY" ? 120 : 0);
  return {
    ...data,
    paid: !!o.paid,
    delivery_location: { lat, lng },
    pickup: { lat: restaurant.lat, lng: restaurant.lng },
    location,
    eta_seconds,
    eta_minutes: eta_seconds === null ? null : Math.ceil(eta_seconds / 60),
  };
}
function distance(a, b) {
  const rad = Math.PI / 180;
  return (
    12742 *
    Math.asin(
      Math.min(
        1,
        Math.sqrt(
          Math.sin(((a.lat - b.lat) * rad) / 2) ** 2 +
            Math.cos(a.lat * rad) *
              Math.cos(b.lat * rad) *
              Math.sin(((a.lng - b.lng) * rad) / 2) ** 2,
        ),
      ),
    )
  );
}

// Collect polls that fall in the same short window on this instance. A
// single statement reads consistent order, restaurant and rider positions.
// Authorization happens before subscription. Resolve only by exact order ID.
let pending = new Map();
function readForStream(id) {
  if (!pending.size) setTimeout(flush, 25);
  return new Promise((resolve, reject) => {
    if (!pending.has(id)) pending.set(id, []);
    pending.get(id).push({ resolve, reject });
  });
}
async function flush() {
  const batch = pending;
  pending = new Map();
  const ids = [...batch.keys()];
  try {
    const rows = await all(
      `SELECT o.*, k.lat AS klat,k.lng AS klng,
 r.lat AS rlat,r.lng AS rlng,r.seen AS rseen
 FROM orders o JOIN actors k ON k.id=o.restaurant_id
 LEFT JOIN actors r ON r.id=o.rider_id
 WHERE o.id IN (${ids.map(() => "?").join(",")})`,
      ...ids,
    );
    const frames = new Map();
    for (const { klat, klng, rlat, rlng, rseen, ...o } of rows) {
      const rider = o.rider_id ? { lat: rlat, lng: rlng, seen: rseen } : null;
      frames.set(
        o.id,
        JSON.stringify(formatSnapshot(o, rider, { lat: klat, lng: klng })),
      );
    }
    for (const [id, listeners] of batch) {
      const frame = frames.get(id);
      for (const listener of listeners) {
        if (frame) listener.resolve(frame);
        else listener.reject(Error("Order missing"));
      }
    }
  } catch (error) {
    for (const listeners of batch.values())
      for (const listener of listeners) listener.reject(error);
  }
}

const streams = new Set();
export function closeStreams() {
  for (const response of streams) response.end();
}
export function stream(reply, id, exp) {
  reply.hijack();
  const res = reply.raw;
  streams.add(res);
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "private, no-store, no-transform",
    "X-Accel-Buffering": "no",
  });
  let prev = "",
    last = 0,
    failedSince = 0,
    timer;
  const end = Math.min(exp * 1000, Date.now() + 240000);
  async function update() {
    if (res.destroyed || res.writableEnded) return;
    if (Date.now() >= end || res.writableLength > 65536) return res.end();
    try {
      const data = await readForStream(id);
      if (Date.now() >= end) return res.end();
      if (res.destroyed || res.writableEnded) return;
      failedSince = 0;
      if (data !== prev || Date.now() - last > 15000) {
        res.write("data: " + data + "\n\n");
        prev = data;
        last = Date.now();
      }
      timer = setTimeout(update, 450);
    } catch (error) {
      failedSince ||= Date.now();
      if (
        !res.destroyed &&
        transient(error) &&
        Date.now() - failedSince < 15000
      ) {
        timer = setTimeout(update, 400 + Math.random() * 200);
        return;
      }
      console.warn("Tracking read failed", error.code);
      res.end();
    }
  }
  res.on("close", () => {
    streams.delete(res);
    clearTimeout(timer);
  });
  update();
}
