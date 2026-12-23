# Tomato Live

One Node 24 service with a Fastify API, a separate dispatch worker thread, a SQLite WAL database, and a responsive browser tracker. Open [the evaluation demo](https://matthew-declared-ooo-planners.trycloudflare.com) or [Swagger UI](https://matthew-declared-ooo-planners.trycloudflare.com/docs). These temporary URLs require the originating Mac and Cloudflare tunnel to stay online. Use WebSocket for live updates through that proxy.

## Run

```sh
npm ci
export JWT_SECRET="$(openssl rand -hex 32)"
export WEBHOOK_SECRET=whsec_aiopen_r2_test
export EVAL_ENABLED=true
npm start
```

Visit http://127.0.0.1:3100/ or /docs. Machine-readable OpenAPI is at /openapi.json. The illustrated demo creates an isolated trip already picked up and sends accelerated location pings. Select **Track an order** with a customer token and ID to follow an actual order. Coordinates are plotted on a schematic route. ETA assumes 16 km/h straight-line travel and two minutes for pickup before departure.

For a persistent deployment run one container with a writable local volume behind HTTPS and enable WebSocket upgrades. Keep the same JWT secret on restart.

```sh
docker build -t tomato-live .
docker run -d --restart unless-stopped --name tomato-live -p 127.0.0.1:3100:3100 -v tomato-data:/data -e JWT_SECRET -e WEBHOOK_SECRET -e EVAL_ENABLED tomato-live
```

HOST, PORT and DB_PATH override bind address, port and database file. Evaluation mode exposes public actor and demo creation. Disable it and rotate both secrets before using private data. This is a mock payment environment with client-supplied prices. Production would need trusted catalog pricing, actor provisioning, refunds, and database backup and retention policies.

## Contract

Use application/json and Authorization Bearer JWT for actor requests. Errors have the shape `{"error":{"code":409,"message":"..."}}`. Limits are 3,000 HTTP requests/minute per verified subject or unauthenticated source IP. JWTs use HS256, sub = actor UUID, role = customer, rider, restaurant or admin. To mint a local admin token with the server environment exported:

```sh
node -e 'console.log(require("jsonwebtoken").sign({role:"admin",sub:crypto.randomUUID()},process.env.JWT_SECRET,{expiresIn:"1h"}))'
```

1. POST /api/eval/actors with `{"riders":2,"customers":1,"restaurants":1,"near":{"lat":12.97,"lng":77.59},"rider_capacity":2}`. Each array contains IDs and 24-hour tokens. Riders start online at near and must POST /api/riders/:id/location with lat and lng every 5 seconds.
2. Customer POST /api/orders with Idempotency-Key and `{"restaurant_id":"...","total":500,"delivery_location":{"lat":12.98,"lng":77.60}}`. Total and webhook amount use identical units. Delivery defaults to pickup. Key scope is per customer. A repeated request returns the same order, mismatched payloads conflict.
3. POST /api/payments/webhook with `{"id":"unique","type":"payment.succeeded","data":{"order_id":"...","amount":500}}`. X-Signature is `t=<unix seconds>,v1=<hex HMAC-SHA256 of timestamp + "." + exact body bytes>`. See client.js. Five-minute tolerance. Replays and second payments return 409. Payment marks the order paid and leaves restaurant acceptance explicit.
4. POST /api/orders/:id/status with `{"status":"ACCEPTED"}`, then READY as restaurant. Only paid PLACED orders can advance. Customer cancellation is allowed through ACCEPTED. Restaurant or admin may cancel through READY. Use CANCELLED. Admin can perform legal transitions.
5. Rider GET /api/riders/:id/offers and POST /api/riders/:id/offers/:offerId/accept with {}. Assignment preserves READY. The assigned rider posts PICKED_UP and then DELIVERED. GET /api/orders/:id returns the current snapshot to involved actors and admins.
6. Customer or admin POST /api/support/ask with `{"order_id":"...","question":"Why is it late?"}`. A local multinomial naive Bayes intent model selects tracking or delay analysis. The order lookup checks ownership. A deterministic formatter and operational classifier report observed conditions, including missing pings, without guessing traffic or kitchen causes. The delay_reason field identifies the current blocker, not proof of lateness.

## Tracking

Connect to **wss://matthew-declared-ooo-planners.trycloudflare.com/api/track** (locally ws://127.0.0.1:3100/api/track). Send the following as the first text frame within five seconds.

```json
{"order_id":"ORDER_UUID","token":"CUSTOMER_OR_ADMIN_JWT"}
```

The server sends an initial JSON order snapshot and changes sampled every 500 ms, with a 15-second heartbeat. Invalid subscriptions close with 1008. Each snapshot includes status, location (lat, lng, seen in Unix ms, online), eta_seconds and eta_minutes. Missing rider data or stale signals give a null ETA. Reconnect to retrieve current state. GET /api/orders/:id/track with bearer auth provides the same snapshots as SSE data frames on direct connections. The temporary tunnel can buffer SSE.

## Dispatch and tests

READY enqueues a durable job in the same transaction. Every 80 ms the worker claims up to 20 due jobs under BEGIN IMMEDIATE. An R-tree bounds the search, then Haversine distance ranks fresh riders within 5 km. Open offers reserve capacity. After 30 seconds untried riders take priority, then least recently tried riders. No match retries after one second. Silence for 60 seconds removes eligibility. A partial unique index allows one open or accepted offer per order. Acceptance rechecks expiry, freshness, capacity and unassigned READY state under the write lock. Completion and cancellation release capacity. Existing assignments require operator intervention if a rider disappears. This design targets a single host.

```sh
npm test                 # isolated database, port 3198
npm run simulate         # live local server, 200 orders and 100 riders
npm run simulate -- 300  # accelerated dispatch run
node smoke.js            # desktop and mobile using installed Chrome
```

Run simulations against an isolated evaluation database with no other active riders nearby. BASE_URL selects a different server for the simulator and browser checks. The simulator periodically moves riders and accelerates pickup and delivery. It checks unique assignments and capacity. The tests also exercise payment forgery, replay, access control, concurrent acceptance, location delivery, expiry, and offline filtering.
