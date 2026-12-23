import { actor, distance, order } from "./store.js";
export function snapshot(o) {
  const { ikey, fingerprint, lat, lng, ...data } = o;
  const r = o.rider_id && actor(o.rider_id),
    restaurant = actor(o.restaurant_id);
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
export function stream(reply, id, exp) {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "X-Accel-Buffering": "no",
  });
  let prev = "",
    last = 0;
  function update() {
    if (Date.now() >= exp * 1000 || res.writableLength > 65536)
      return res.end();
    const data = JSON.stringify(snapshot(order(id)));
    if (data !== prev || Date.now() - last > 15000) {
      res.write("data: " + data + "\n\n");
      prev = data;
      last = Date.now();
    }
  }
  const timer = setInterval(update, 500);
  res.on("close", () => clearInterval(timer));
  update();
}
