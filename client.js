import { createHmac, randomUUID } from "node:crypto";
export const base = process.env.BASE_URL || "http://127.0.0.1:3100";
export async function api(path, user, body, extra = {}) {
  const r = await fetch(base + "/api/" + path, {
    signal: AbortSignal.timeout(8000),
    method: body ? "POST" : "GET",
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...(user ? { Authorization: "Bearer " + user.token } : {}),
      ...extra,
    },
    body: JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok)
    throw Object.assign(Error(path + " " + JSON.stringify(data)), {
      status: r.status,
    });
  return data;
}
export function payment(o, t = Math.floor(Date.now() / 1000)) {
  if (!process.env.WEBHOOK_SECRET)
    throw Error("Set WEBHOOK_SECRET before signing mock payments");
  const body = {
    id: randomUUID(),
    type: "payment.succeeded",
    data: { order_id: o.id, amount: o.total },
  };
  const sig = createHmac("sha256", process.env.WEBHOOK_SECRET)
    .update(t + "." + JSON.stringify(body))
    .digest("hex");
  return [
    "payments/webhook",
    null,
    body,
    { "X-Signature": "t=" + t + ",v1=" + sig },
  ];
}
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const status = (o, u, status, dispatch) =>
  api("orders/" + o.id + "/status", u, { status, dispatch });
export const offers = (r) =>
  api("riders/" + r.id + "/offers", r).then((d) => d.offers);
export const accept = (r, f) =>
  api("riders/" + r.id + "/offers/" + f.offer_id + "/accept", r, {});
export const ping = (r, p) => api("riders/" + r.id + "/location", r, p);
export const place = (c, r, p, key = randomUUID()) =>
  api(
    "orders",
    c,
    { restaurant_id: r.id, total: 500, delivery_location: p },
    { "Idempotency-Key": key },
  );
