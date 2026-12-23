import { actor, order } from "./database.js";
export async function snapshot(o) {
  const { ikey, fingerprint, lat, lng, ...data } = o;
  const r = o.rider_id && (await actor(o.rider_id)),
    restaurant = await actor(o.restaurant_id);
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

export function stream(reply, id, exp) {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "private, no-cache, no-transform",
    "X-Accel-Buffering": "no",
  });
  let prev = "",
    last = 0,
    timer;
  const end = Math.min(exp * 1000, Date.now() + 240000);
  async function update() {
    if (res.destroyed || res.writableEnded) return;
    if (Date.now() >= end || res.writableLength > 65536) return res.end();
    try {
      const data = JSON.stringify(await snapshot(await order(id)));
      if (data !== prev || Date.now() - last > 15000) {
        res.write("data: " + data + "\n\n");
        prev = data;
        last = Date.now();
      }
      timer = setTimeout(update, 650);
    } catch {
      res.end();
    }
  }
  res.on("close", () => clearTimeout(timer));
  update();
}
