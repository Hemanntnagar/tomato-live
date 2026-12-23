import Fastify from "fastify";
import swagger from "@fastify/swagger";
import ui from "@fastify/swagger-ui";
import limit from "@fastify/rate-limit";
import jwt from "jsonwebtoken";
import { randomUUID, createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { actor, order, one, all, run, atomic, load } from "./store.js";
import { snapshot, stream } from "./tracking.js";
import { ask } from "./support.js";
const { JWT_SECRET, WEBHOOK_SECRET, EVAL_ENABLED } = process.env;
if (!WEBHOOK_SECRET || !(JWT_SECRET?.length >= 32))
  throw Error("Set WEBHOOK_SECRET and JWT_SECRET (32+ characters)");
const app = Fastify({
  bodyLimit: 65536,
  ajv: { customOptions: { coerceTypes: false } },
});
await app.register(swagger, {
  openapi: {
    info: { title: "Tomato Live", version: "1.0.0" },
    components: {
      securitySchemes: { jwt: { type: "http", scheme: "bearer" } },
    },
  },
});
await app.register(ui, { routePrefix: "/docs" });
await app.register(limit, {
  max: 3000,
  timeWindow: 60000,
  keyGenerator: (req) => {
    try {
      return jwt.verify(req.headers.authorization?.slice(7), JWT_SECRET, {
        algorithms: ["HS256"],
      }).sub;
    } catch {
      return req.ip;
    }
  },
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
  if (code >= 500) console.error(e);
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
        try {
          req.user = jwt.verify(
            req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1],
            JWT_SECRET,
            { algorithms: ["HS256"] },
          );
        } catch {
          check(false, 401, "Invalid bearer token");
        }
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
    ({ body: b }) => {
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
      atomic(() => {
        for (const [key, list] of Object.entries(result))
          for (const a of list) {
            run(
              "INSERT INTO actors(id,role,capacity,lat,lng) VALUES(?,?,?,?,?)",
              a.id,
              key.slice(0, -1),
              a.capacity || 0,
              b.near.lat,
              b.near.lng,
            );
            if (a.capacity)
              run(
                "UPDATE actors SET lat=lat,seen=? WHERE id=?",
                Date.now(),
                a.id,
              );
          }
      });
      return result;
    },
  );
function owned(id, u) {
  const o = order(id);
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
      items: { type: "array", maxItems: 100, items: { type: "object" } },
    },
    ["restaurant_id"],
  ),
  ({ body: b, user, headers }, res) =>
    atomic(() => {
      const r = actor(b.restaurant_id);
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
      const old = one(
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
      run(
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
      return snapshot(order(id));
    }),
  obj({ "idempotency-key": str }),
);
get("orders/:id", "customer restaurant rider admin", (q) =>
  snapshot(owned(q.params.id, q.user)),
);
get("orders/:id/track", "customer admin", (q, res) =>
  stream(res, owned(q.params.id, q.user).id, q.user.exp),
);
post(
  "support/ask",
  "customer admin",
  obj({ order_id: str, question: str, message: str }, ["order_id"]),
  (q) => {
    const question = q.body.question || q.body.message;
    check(question, 400, "Question required");
    return ask(question, () => snapshot(owned(q.body.order_id, q.user)));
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
  (q) => {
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
    return atomic(() => {
      const { id, data } = q.body,
        o = order(data.order_id);
      check(o, 404, "Order not found");
      check(
        !one("SELECT 1 FROM events WHERE id=?", id) && !o.paid,
        409,
        "Duplicate payment",
      );
      check(
        o.status === "PLACED" && o.total === data.amount,
        409,
        "Payment does not match",
      );
      run("INSERT INTO events VALUES(?,?)", id, o.id);
      run("UPDATE orders SET paid=1 WHERE id=?", o.id);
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
  obj({ status: { enum: [...Object.keys(transitions), "CANCELLED"] } }),
  (q) =>
    atomic(() => {
      const o = owned(q.params.id, q.user),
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
        run("DELETE FROM jobs WHERE order_id=?", o.id);
        run(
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
          run("INSERT INTO jobs VALUES(?,?)", o.id, Date.now());
      }
      run(
        "UPDATE orders SET status=?,changed=? WHERE id=?",
        s,
        Date.now(),
        o.id,
      );
      return snapshot(order(o.id));
    }),
);
post("riders/:id/location", "rider", point, (q) => {
  const seen = Date.now();
  run(
    "UPDATE actors SET lat=?,lng=?,seen=? WHERE id=?",
    q.body.lat,
    q.body.lng,
    seen,
    q.params.id,
  );
  return { online: true, seen };
});
get("riders/:id/offers", "rider", (q) => ({
  offers: all(
    "SELECT offer_id,order_id,expires FROM offers WHERE rider_id=? AND state='open' AND expires>?",
    q.params.id,
    Date.now(),
  ),
}));
post("riders/:id/offers/:offerId/accept", "rider", null, (q) =>
  atomic(() => {
    const r = actor(q.params.id),
      now = Date.now();
    const f = one(
      "SELECT * FROM offers WHERE offer_id=? AND rider_id=? AND state='open' AND expires>?",
      q.params.offerId,
      r.id,
      now,
    );
    check(f, 409, "Offer unavailable");
    check(
      r.seen > now - 60000 && load(r.id) < r.capacity,
      409,
      "Offline or full",
    );
    check(
      run(
        "UPDATE orders SET rider_id=?,changed=? WHERE id=? AND status='READY' AND rider_id IS NULL",
        r.id,
        now,
        f.order_id,
      ).changes,
    );
    run("UPDATE offers SET state='accepted' WHERE offer_id=?", f.offer_id);
    run("DELETE FROM jobs WHERE order_id=?", f.order_id);
    return snapshot(order(f.order_id));
  }),
);
// Isolated sample trip. Capacity zero prevents demo riders from taking eval orders.
if (EVAL_ENABLED === "true")
  post("eval/trip", null, null, () =>
    atomic(() => {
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
        run(
          "INSERT INTO actors(id,role,capacity,lat,lng,seen) VALUES(?,?,0,?,?,?)",
          key,
          role,
          12.96,
          77.58,
          now,
        );
      }
      run(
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
app.get("/", { schema: { hide: true } }, (_, res) =>
  res.type("text/html").send(readFileSync("index.html")),
);
app.get("/openapi.json", { schema: { hide: true } }, () => app.swagger());
import { WebSocketServer } from "ws";
const sockets = new WebSocketServer({
  server: app.server,
  path: "/api/track",
  maxPayload: 4096,
});
sockets.on("connection", (socket) => {
  let timer = setTimeout(() => socket.close(1008), 5000);
  socket.on("error", () => socket.terminate());
  socket.on("close", () => clearInterval(timer));
  socket.once("message", (raw) => {
    clearTimeout(timer);
    try {
      const { order_id, token } = JSON.parse(raw);
      const user = jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"] });
      check(["customer", "admin"].includes(user.role), 403);
      owned(order_id, user);
      let last = "",
        sent = 0;
      function update() {
        if (Date.now() >= user.exp * 1000 || socket.bufferedAmount > 65536)
          return socket.close(1008);
        const data = JSON.stringify(snapshot(order(order_id)));
        if (last !== data || Date.now() - sent > 15000) {
          socket.send(data);
          sent = Date.now();
          last = data;
        }
      }
      timer = setInterval(update, 500);
      update();
    } catch {
      clearInterval(timer);
      socket.close(1008, "Invalid subscription");
    }
  });
});
const worker = new Worker(new URL("./dispatch.js", import.meta.url));
worker.on("error", (e) => {
  console.error(e);
  process.exit(1);
});
await app.listen({
  port: Number(process.env.PORT || 3100),
  host: process.env.HOST || "127.0.0.1",
});
console.log("Listening");
