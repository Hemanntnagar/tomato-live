import Fastify from "fastify";
import swagger from "@fastify/swagger";

import limit from "@fastify/rate-limit";
import jwt from "jsonwebtoken";
import { randomUUID, createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { send } from "@vercel/queue";
import {
  actor,
  order,
  one,
  all,
  run,
  atomic,
  load,
  hosted,
} from "./database.js";
import { snapshot, stream } from "./tracking.js";
import { ask } from "./support.js";
const { JWT_SECRET, WEBHOOK_SECRET, EVAL_ENABLED } = process.env;
if (!(JWT_SECRET?.length >= 32)) throw Error("Set JWT_SECRET (32+ characters)");
const webhookReady =
  WEBHOOK_SECRET?.length >= 32 && WEBHOOK_SECRET !== JWT_SECRET;
if (!webhookReady)
  console.warn(
    "Payments disabled. Set WEBHOOK_SECRET to a distinct value of at least 32 characters.",
  );
const app = Fastify({
  bodyLimit: 65536,
  ajv: { customOptions: { coerceTypes: false } },
});
app.addHook("onRequest", async (req, res) => {
  res
    .header("X-Content-Type-Options", "nosniff")
    .header("Referrer-Policy", "no-referrer")
    .header("X-Frame-Options", "DENY");
  if (req.url.startsWith("/api/"))
    res.header("Cache-Control", "private, no-store");
  if (req.url.split("?")[0] === "/")
    res.header(
      "Content-Security-Policy",
      "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    );
});
await app.register(swagger, {
  openapi: {
    info: { title: "Tomato Live", version: "1.0.0" },
    components: {
      securitySchemes: { jwt: { type: "http", scheme: "bearer" } },
    },
  },
});
app.get("/docs", { schema: { hide: true } }, (_, res) =>
  res.type("text/html; charset=utf-8").send(readFileSync("public/docs.html")),
);
for (const asset of ["swagger-ui.css", "swagger-ui-bundle.js"])
  app.get("/docs/static/" + asset, { schema: { hide: true } }, (_, res) =>
    res
      .type(
        asset.endsWith("js")
          ? "application/javascript; charset=utf-8"
          : "text/css",
      )
      .send(readFileSync("node_modules/@fastify/swagger-ui/static/" + asset)),
  );

app.decorateRequest("user", null);
app.addHook("onRequest", async (req) => {
  const token = req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
  if (!token) return;
  try {
    const user = jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"] });
    if (
      typeof user.sub === "string" &&
      user.sub.trim() &&
      Number.isSafeInteger(user.exp)
    )
      req.user = user;
  } catch (error) {
    if (!(error instanceof jwt.JsonWebTokenError)) throw error;
    // Invalid credentials share the unauthenticated IP quota.
  }
});
await app.register(limit, {
  max: 3000,
  timeWindow: 60000,
  keyGenerator: (req) => (req.user ? "actor:" + req.user.sub : "ip:" + req.ip),
});
app.get("/api/health", async (req, res) => {
  try {
    await one("SELECT id FROM orders LIMIT 1");
    return { status: "ok" };
  } catch (e) {
    console.error(
      JSON.stringify({ event: "health", code: e.code, request: req.id }),
    );
    return res.code(503).send({ status: "unavailable" });
  }
});
app.removeContentTypeParser("application/json");
app.addContentTypeParser(
  "application/json",
  { parseAs: "buffer" },
  (req, b, done) => {
    req.bytes = b;
    try {
      done(null, b.length ? JSON.parse(b) : {});
    } catch {
      done(Object.assign(Error("Invalid JSON"), { statusCode: 400 }));
    }
  },
);
function check(ok, statusCode = 409, message = "Conflict") {
  if (!ok) throw Object.assign(Error(message), { statusCode });
}
function error(reply, code, message) {
  return reply.code(code).send({ error: { code, message } });
}
app.setErrorHandler((e, req, res) => {
  const code = e.statusCode || 500;
  if (code >= 500)
    console.error(
      JSON.stringify({
        request: req.id,
        route: req.routeOptions.url,
        code: e.code,
        status: code,
      }),
    );
  return error(res, code, code >= 500 ? "Internal error" : e.message);
});
app.setNotFoundHandler((q, r) => error(r, 404, "Not found"));
const str = { type: "string", minLength: 1, maxLength: 256 },
  amount = { type: "number", exclusiveMinimum: 0, maximum: 1e9 };
const obj = (properties, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
});
const point = obj({
  lat: { type: "number", minimum: -90, maximum: 90 },
  lng: { type: "number", minimum: -180, maximum: 180 },
});
function route(method, path, roles, body, handler, headers) {
  app.route({
    method,
    url: "/api/" + path,
    schema: {
      ...(body ? { body } : {}),
      ...(headers ? { headers } : {}),
      security: roles ? [{ jwt: [] }] : [],
      description: roles || "Public test/provider endpoint",
    },
    handler: async (req, res) => {
      if (roles) {
        check(
          req.user && req.user.exp > Date.now() / 1000,
          401,
          "Invalid bearer token",
        );
        check(roles.split(" ").includes(req.user.role), 403, "Forbidden");
        if (path.startsWith("riders/"))
          check(req.user.sub === req.params.id, 403, "Wrong rider");
      }
      return handler(req, res);
    },
  });
}
const post = (...args) => route("POST", ...args),
  get = (path, roles, h) => route("GET", path, roles, null, h);
const count = { type: "integer", minimum: 0, maximum: 500 };
if (EVAL_ENABLED === "true")
  post(
    "eval/actors",
    null,
    obj(
      {
        riders: count,
        customers: count,
        restaurants: count,
        near: point,
        rider_capacity: { ...count, minimum: 1, maximum: 10 },
      },
      ["near"],
    ),
    async ({ body: b }) => {
      const result = {};
      for (const role of ["rider", "restaurant", "customer"]) {
        result[role + "s"] = Array.from({ length: b[role + "s"] || 0 }, () => {
          const id = randomUUID(),
            capacity = role === "rider" ? b.rider_capacity || 2 : undefined;
          return {
            id,
            capacity,
            token: jwt.sign({ sub: id, role }, JWT_SECRET, {
              expiresIn: "24h",
            }),
          };
        });
      }
      await atomic(async () => {
        if (hosted) {
          const rows = Object.entries(result).flatMap(([key, list]) =>
            list.map((a) => ({
              id: a.id,
              role: key.slice(0, -1),
              capacity: a.capacity || 0,
              seen: a.capacity ? Date.now() : null,
            })),
          );
          await run(
            "INSERT INTO actors(id,role,capacity,lat,lng,seen) SELECT id,role,capacity,?,?,seen FROM jsonb_to_recordset(?::jsonb) AS r(id text,role text,capacity int,seen bigint)",
            b.near.lat,
            b.near.lng,
            JSON.stringify(rows),
          );
          return;
        }
        for (const [key, list] of Object.entries(result))
          for (const a of list) {
            await run(
              "INSERT INTO actors(id,role,capacity,lat,lng) VALUES(?,?,?,?,?)",
              a.id,
              key.slice(0, -1),
              a.capacity || 0,
              b.near.lat,
              b.near.lng,
            );
            if (a.capacity)
              await run(
                "UPDATE actors SET lat=lat,seen=? WHERE id=?",
                Date.now(),
                a.id,
              );
          }
      });
      return result;
    },
  );
async function owned(id, u) {
  const o = await order(id);
  check(o, 404, "Order not found");
  check(u.role === "admin" || o[u.role + "_id"] === u.sub, 403, "Forbidden");
  return o;
}
post(
  "orders",
  "customer",
  obj(
    {
      restaurant_id: str,
      total: amount,
      delivery_location: point,
      dropoff: point,
      customer_id: str,
      items: {
        type: "array",
        maxItems: 100,
        items: obj(
          {
            price: amount,
            unit_price: amount,
            quantity: { type: "integer", minimum: 1 },
            qty: { type: "integer", minimum: 1 },
          },
          [],
        ),
      },
    },
    ["restaurant_id"],
  ),
  ({ body: b, user, headers }, res) =>
    atomic(async () => {
      const r = await actor(b.restaurant_id);
      check(r?.role === "restaurant", 404, "Restaurant not found");
      check(
        !b.customer_id || b.customer_id === user.sub,
        403,
        "Wrong customer",
      );
      const total =
        b.total ??
        b.items?.reduce(
          (s, i) => s + (i.price ?? i.unit_price) * (i.quantity ?? i.qty ?? 1),
          0,
        );
      check(
        Number.isFinite(total) && total > 0 && total <= 1e9,
        400,
        "Supply a positive total or priced items",
      );
      const { lat, lng } = b.delivery_location || b.dropoff || r;
      const key = headers["idempotency-key"],
        fingerprint = JSON.stringify([r.id, total, lat, lng, b.items]);
      if (hosted)
        await one(
          "SELECT pg_advisory_xact_lock(hashtextextended(?,42))",
          user.sub + key,
        );
      const old = await one(
        "SELECT * FROM orders WHERE customer_id=? AND ikey=?",
        user.sub,
        key,
      );
      if (old) {
        check(
          old.fingerprint === fingerprint,
          409,
          "Key reused with different order",
        );
        return snapshot(old);
      }
      const id = randomUUID(),
        now = Date.now();
      await run(
        "INSERT INTO orders(id,customer_id,restaurant_id,total,status,lat,lng,created,changed,ikey,fingerprint) VALUES(?,?,?,?,'PLACED',?,?,?,?,?,?)",
        id,
        user.sub,
        r.id,
        total,
        lat,
        lng,
        now,
        now,
        key,
        fingerprint,
      );
      res.code(201);
      return snapshot(await order(id));
    }),
  obj({ "idempotency-key": str }),
);
get("orders/:id", "customer restaurant rider admin", async (q) =>
  snapshot(await owned(q.params.id, q.user)),
);
get("orders/:id/track", "customer admin", async (q, res) =>
  stream(res, (await owned(q.params.id, q.user)).id, q.user.exp),
);
post(
  "support/ask",
  "customer admin",
  obj({ order_id: str, question: str, message: str }, ["order_id"]),
  async (q) => {
    const question = q.body.question || q.body.message;
    check(question?.trim(), 400, "Question required");
    const data = await snapshot(await owned(q.body.order_id, q.user));
    return ask(question, () => data);
  },
);
post(
  "payments/webhook",
  null,
  obj({
    id: str,
    type: { const: "payment.succeeded" },
    data: obj({ order_id: str, amount }),
  }),
  async (q) => {
    check(webhookReady, 503, "Payment processing unavailable");
    const m = /^t=(\d+),\s*v1=([a-f\d]{64})$/i.exec(q.headers["x-signature"]);
    check(
      m && Math.abs(Date.now() / 1000 - Number(m[1])) <= 300,
      401,
      "Invalid timestamp or signature",
    );
    const mac = createHmac("sha256", WEBHOOK_SECRET)
      .update(m[1] + ".")
      .update(q.bytes)
      .digest();
    check(
      timingSafeEqual(mac, Buffer.from(m[2], "hex")),
      401,
      "Invalid signature",
    );
    return atomic(async () => {
      const { id, data } = q.body,
        o = await order(data.order_id);
      check(o, 404, "Order not found");
      check(
        !(await one("SELECT 1 FROM events WHERE id=?", id)) && !o.paid,
        409,
        "Duplicate payment",
      );
      check(
        o.status === "PLACED" && o.total === data.amount,
        409,
        "Payment does not match",
      );
      await run("INSERT INTO events VALUES(?,?)", id, o.id);
      await run("UPDATE orders SET paid=1 WHERE id=?", o.id);
      return { received: true };
    });
  },
  obj({ "x-signature": str }),
);
const transitions = {
  ACCEPTED: ["PLACED", "restaurant"],
  READY: ["ACCEPTED", "restaurant"],
  PICKED_UP: ["READY", "rider"],
  DELIVERED: ["PICKED_UP", "rider"],
};
post(
  "orders/:id/status",
  "customer restaurant rider admin",
  obj(
    {
      status: { enum: [...Object.keys(transitions), "CANCELLED"] },
      dispatch: { enum: ["automatic", "offer"] },
    },
    ["status"],
  ),
  async (q) =>
    atomic(async () => {
      const o = await owned(q.params.id, q.user),
        s = q.body.status,
        role = q.user.role;
      if (s === "CANCELLED") {
        check(role !== "rider", 403, "Riders cannot cancel");
        check(
          ["PLACED", "ACCEPTED"].includes(o.status) ||
            (o.status === "READY" && role !== "customer"),
          409,
          "Too late to cancel",
        );
        await run("DELETE FROM jobs WHERE order_id=?", o.id);
        await run(
          "UPDATE offers SET state='cancelled' WHERE order_id=? AND state='open'",
          o.id,
        );
      } else {
        const [from, who] = transitions[s];
        check(role === who || role === "admin", 403, "Wrong role");
        check(
          o.status === from && o.paid && (who !== "rider" || o.rider_id),
          409,
          "Illegal transition or payment pending",
        );
        if (s === "READY")
          await run(
            "INSERT INTO jobs(order_id,due,automatic) VALUES(?,?,?)",
            o.id,
            Date.now(),
            q.body.dispatch === "offer" ? 0 : 1,
          );
      }
      await run(
        "UPDATE orders SET status=?,changed=? WHERE id=?",
        s,
        Date.now(),
        o.id,
      );
      // Hold the order lock until publish succeeds. The consumer waits for
      // this transaction before reading its job, even on immediate delivery.
      if (hosted && s === "READY") await send("tomato-dispatch", { id: o.id });
      return snapshot(await order(o.id));
    }),
);
post("riders/:id/location", "rider", point, async (q) => {
  const seen = Date.now();
  await run(
    "UPDATE actors SET lat=?,lng=?,seen=? WHERE id=?",
    q.body.lat,
    q.body.lng,
    seen,
    q.params.id,
  );
  return { online: true, seen };
});
get("riders/:id/orders", "rider", async (q) => ({
  orders: await all(
    "SELECT id,status FROM orders WHERE rider_id=? AND status IN ('READY','PICKED_UP') ORDER BY changed",
    q.params.id,
  ),
}));
get("riders/:id/offers", "rider", async (q) => ({
  offers: await all(
    "SELECT offer_id,order_id,expires FROM offers WHERE rider_id=? AND state='open' AND expires>?",
    q.params.id,
    Date.now(),
  ),
}));
post("riders/:id/offers/:offerId/accept", "rider", null, async (q) =>
  atomic(async () => {
    const r = hosted
        ? await one("SELECT * FROM actors WHERE id=? FOR UPDATE", q.params.id)
        : await actor(q.params.id),
      now = Date.now();
    const f = await one(
      "SELECT * FROM offers WHERE offer_id=? AND rider_id=? AND state='open' AND expires>?",
      q.params.offerId,
      r.id,
      now,
    );
    if (hosted && f) {
      await order(f.order_id);
      // Do not let a reservation expire between validation and conversion
      // while a dispatcher counts available slots.
      await one("SELECT pg_advisory_xact_lock(752901)");
      check(
        await one(
          "SELECT 1 FROM offers WHERE offer_id=? AND state='open' AND expires>?",
          f.offer_id,
          Date.now(),
        ),
        409,
        "Offer expired",
      );
    }
    check(f, 409, "Offer unavailable");
    check(
      r.seen > Date.now() - 60000 && (await load(r.id)) < r.capacity,
      409,
      "Offline or full",
    );
    check(
      (
        await run(
          "UPDATE orders SET rider_id=?,changed=? WHERE id=? AND status='READY' AND rider_id IS NULL",
          r.id,
          now,
          f.order_id,
        )
      ).changes,
    );
    await run(
      "UPDATE offers SET state='accepted' WHERE offer_id=?",
      f.offer_id,
    );
    await run("DELETE FROM jobs WHERE order_id=?", f.order_id);
    return snapshot(await order(f.order_id));
  }),
);
// Isolated sample trip. Capacity zero prevents demo riders from taking eval orders.
if (EVAL_ENABLED === "true")
  post("eval/trip", null, null, () =>
    atomic(async () => {
      const c = randomUUID(),
        r = randomUUID(),
        k = randomUUID(),
        id = randomUUID(),
        now = Date.now();
      for (const [key, role] of [
        [c, "customer"],
        [r, "rider"],
        [k, "restaurant"],
      ]) {
        await run(
          "INSERT INTO actors(id,role,capacity,lat,lng,seen) VALUES(?,?,0,?,?,?)",
          key,
          role,
          12.96,
          77.58,
          now,
        );
      }
      await run(
        "INSERT INTO orders(id,customer_id,restaurant_id,total,status,paid,rider_id,lat,lng,created,changed) VALUES(?,?,?,480,'PICKED_UP',1,?,?,?,?,?)",
        id,
        c,
        k,
        r,
        12.976,
        77.603,
        now - 600000,
        now,
      );
      const token = (sub, role) =>
        jwt.sign({ sub, role }, JWT_SECRET, { expiresIn: "1h" });
      return {
        id,
        token: token(c, "customer"),
        rider: r,
        riderToken: token(r, "rider"),
      };
    }),
  );
for (const asset of [
  "tracking-client.js",
  "city.js",
  "tracker.js",
  "tracker.css",
  "courier.svg",
  "dm-sans.woff2",
  "bricolage-grotesque.woff2",
  "dm-sans-license.txt",
  "bricolage-grotesque-license.txt",
]) {
  const mime = {
    js: "application/javascript; charset=utf-8",
    css: "text/css",
    woff2: "font/woff2",
    svg: "image/svg+xml",
    txt: "text/plain",
  };
  let bytes;
  app.get("/" + asset, { schema: { hide: true } }, (_, res) =>
    res
      .type(mime[asset.split(".").pop()])
      .header(
        "Cache-Control",
        asset.endsWith(".woff2") ? "public, max-age=86400" : "no-cache",
      )
      .send((bytes ??= readFileSync("public/" + asset))),
  );
}
app.get("/", { schema: { hide: true } }, (_, res) =>
  res.type("text/html; charset=utf-8").send(readFileSync("public/index.html")),
);
app.get("/openapi.json", { schema: { hide: true } }, () => app.swagger());

export default app;
