# Tomato Live

[Live tracker](https://tomato-live-dispatch.vercel.app) · [API documentation](https://tomato-live-dispatch.vercel.app/docs) · [OpenAPI](https://tomato-live-dispatch.vercel.app/openapi.json)

Vercel hosts the frontend and Fastify functions in iad1. Neon PostgreSQL stores actors, orders, locations, payment events, offers and jobs. Vercel Queues wakes the dispatch consumer immediately and schedules expiry checks. The deployment operates independently of the local development server.

**Interview demo** · Run `npm run walkthrough` with Node 24 and dependencies installed. See the [talk track and expected results](WALKTHROUGH.md).

## Run

Use Node 24 and a clean shell without DATABASE_URL or VERCEL for SQLite. Use two distinct secrets of at least 32 characters. Existing installations using the old sample webhook key must rotate it and configure signing clients before accepting payments. Missing, short or reused webhook secrets disable payment processing with HTTP 503 while tracking remains available. Never enable evaluation on a private database.

```sh
npm ci
export JWT_SECRET="$(openssl rand -hex 32)"
export WEBHOOK_SECRET="$(openssl rand -hex 32)"
export EVAL_ENABLED=true
npm start
```

Visit http://127.0.0.1:3100/ or /docs. Machine-readable OpenAPI is at /openapi.json. The illustrated demo creates an isolated trip already picked up and sends accelerated location pings. Select **Track an order** with a customer token and ID to follow an actual order. Coordinates are plotted on a schematic route. ETA assumes 16 km/h straight-line travel and two minutes for pickup before departure.

For a standalone deployment run one container with a writable local volume behind HTTPS. Keep the same JWT secret on restart.

```sh
docker build -t tomato-live .
docker run -d --restart unless-stopped --name tomato-live -p 127.0.0.1:3100:3100 -v tomato-data:/data -e JWT_SECRET -e WEBHOOK_SECRET -e EVAL_ENABLED tomato-live
```

HOST, PORT and DB_PATH override bind address, port and database file. Evaluation mode exposes public actor and demo creation. Disable it and rotate both secrets before using private data. This is a mock payment environment with client-supplied prices. Production would need trusted catalog pricing, actor provisioning, refunds, and database backup and retention policies.

## Contract

Use application/json and Authorization Bearer JWT for actor requests. Errors have the shape `{"error":{"code":409,"message":"..."}}`. Limits are 3,000 HTTP requests/minute per verified subject or unauthenticated source IP. JWTs require an integer exp in Unix seconds and use HS256, sub = actor UUID, role = customer, rider, restaurant or admin. To mint a local admin token with the server environment exported:

```sh
node -e 'console.log(require("jsonwebtoken").sign({role:"admin",sub:crypto.randomUUID()},process.env.JWT_SECRET,{expiresIn:"1h"}))'
```

1. POST /api/eval/actors with `{"riders":2,"customers":1,"restaurants":1,"near":{"lat":12.97,"lng":77.59},"rider_capacity":2}`. Each array contains IDs and 24-hour tokens. Riders start online at near and must POST /api/riders/:id/location with lat and lng every 5 seconds.
2. Customer POST /api/orders with Idempotency-Key and `{"restaurant_id":"...","total":500,"delivery_location":{"lat":12.98,"lng":77.60}}`. Total and webhook amount use identical units. Delivery defaults to pickup. Key scope is per customer. A repeated request returns the same order, mismatched payloads conflict.
3. POST /api/payments/webhook with `{"id":"unique","type":"payment.succeeded","data":{"order_id":"...","amount":500}}`. X-Signature is `t=<unix seconds>,v1=<hex HMAC-SHA256 of timestamp + "." + exact body bytes>`. See client.js. Five-minute tolerance. Replays and second payments return 409. Payment marks the order paid and leaves restaurant acceptance explicit.
4. POST /api/orders/:id/status with `{"status":"ACCEPTED"}`, then READY as restaurant. Only paid PLACED orders can advance. Customer cancellation is allowed through ACCEPTED. Restaurant or admin may cancel through READY. Use CANCELLED. Admin can perform legal transitions.
5. READY defaults to automatic assignment. Poll GET /api/riders/:id/orders for active order IDs and statuses, then GET /api/orders/:id for details. The READY response can precede assignment. For optional rider confirmation, send `{"status":"READY","dispatch":"offer"}` instead. In that mode use GET /api/riders/:id/offers and POST /api/riders/:id/offers/:offerId/accept with {}. Assignment preserves READY. The assigned rider posts PICKED_UP and then DELIVERED. GET /api/orders/:id returns the current snapshot to involved actors and admins.
6. Customer or admin POST /api/support/ask with `{"order_id":"...","question":"Why is it late?"}`. A local multinomial naive Bayes intent model selects tracking or delay analysis. The order lookup checks ownership. A deterministic formatter and operational classifier report observed conditions, including missing pings, without guessing traffic or kitchen causes. The delay_reason field identifies the current blocker, not proof of lateness.

## Tracking

Use a streaming HTTP client with the customer or admin bearer token.

```sh
curl -N -H "Authorization: Bearer $TOKEN" "https://tomato-live-dispatch.vercel.app/api/orders/$ORDER_ID/track"
```

The SSE endpoint returns a snapshot immediately, starts a new poll 450 ms after each read, groups polls arriving within 25 ms on the same instance into one database query, and sends a heartbeat snapshot every 15 seconds. Each frame contains status, location (lat, lng, seen in Unix ms, online), eta_seconds and eta_minutes. Stale signals give a null ETA. Streams close after four minutes or on token expiry. The dashboard reconnects automatically and reads the latest state. No historical playback is required.

## Vercel deployment

Use Node 24, connect a dedicated Neon integration (DATABASE_URL), and set JWT_SECRET, WEBHOOK_SECRET and EVAL_ENABLED in production. Deploy with the root vercel.json. The build applies schema.sql idempotently through migrate.js. The Vercel queue topic tomato-dispatch triggers api/worker.js. The app uses the deployment's queue identity. Do not commit environment files. Only on an authorized, isolated evaluation deployment, export its WEBHOOK_SECRET and EVAL_URL and run:

```sh
BASE_URL="$EVAL_URL" node verify-cloud.js --expiry
npm run smoke  # isolated local Chrome run
```

The first test creates evaluation data, waits for actual offer expiry, races eight accepts and checks movement, support, cancellation and delivery. The browser check requires Chrome.

## Dispatch and tests

READY enqueues a durable job in the same transaction. In production the order lock is held through queue publication. Publish failure rolls back READY. The worker locks the same order, checks its durable due time, and serializes reservations with a PostgreSQL advisory lock. A GiST point index bounds the Haversine search to 5 km. Consumers reschedule pending jobs and ignore completed ones. Rider row locks protect capacity during concurrent accepts. Without DATABASE_URL, local development uses a SQLite WAL database, an R-tree and a worker thread polling every 80 ms. Automatic dispatch sets rider_id and removes the job in one transaction. The simulator, cloud verifier and tracking load client explicitly exercise offer mode. Open offers reserve capacity. After 30 seconds untried riders take priority, then least recently tried riders. No match retries after two seconds in production or one second locally. Silence for 60 seconds removes eligibility. A partial unique index allows one open or accepted offer per order. Acceptance rechecks expiry, freshness, capacity and unassigned READY state under the write lock. Completion and cancellation release capacity. Existing assignments require operator intervention if a rider disappears. Rate limiting is per function instance on Vercel.

```sh
npm test                 # isolated database and ephemeral port
npm run simulate         # live local server, 200 orders and 100 riders
npm run simulate -- 300  # accelerated dispatch run
node smoke.js            # desktop and mobile using installed Chrome
```

Run simulations against an isolated evaluation database with no other active riders nearby. BASE_URL selects a different server for the simulator. Browser checks always launch isolated local servers. The simulator periodically moves riders and accelerates pickup and delivery. It checks unique assignments and capacity. The tests also exercise payment forgery, replay, access control, concurrent acceptance, location delivery, expiry, and offline filtering.

### Production load check

Run only against an authorized evaluation deployment. This creates persistent test actors and orders, signs mock payments and uses the live dispatch queue.

```sh
BASE_URL=https://tomato-live-dispatch.vercel.app npm run simulate -- 300
```

The simulator uses a randomized service area, 100 riders with two slots each, five-second position updates and up to 36 concurrent order requests. After all orders are READY, it accepts offers in waves, checks capacity before releasing slots, and samples one SSE subscription through movement and delivery. It reads every order back to confirm payment, final status and assigned rider. The two-minute deadline starts after initial rider setup and ends at the last delivery response. Pickup and delivery are accelerated.

The first production run encountered a transport timeout during acceptance. The simulator now bounds request time, reuses creation keys and checks saved state before retrying ambiguous writes. HTTP rejections still fail the run. On failure it attempts to close only its own unfinished orders.

The successful rerun against production revision `0f8cb8a` recorded 300 unique deliveries in 21.723 seconds and finished all 300 readbacks at 23.792 seconds. All 100 riders participated, peak active load was two, and 500 pings succeeded. There were no duplicate assignments, capacity violations or retries. The sampled ETA changed from 481 to 477 seconds before reaching zero on delivery. This is a burst test with one tracking subscriber, not a sustained throughput benchmark.

### Simultaneous customer tracking test

Run only on an authorized evaluation deployment. This creates persistent mock orders and uses the real API, dispatch queue, database and SSE endpoints.

```sh
BASE_URL=https://tomato-live-dispatch.vercel.app node tracking-load.js
```

The test uses 300 distinct customer tokens and 100 riders with three slots each so all 300 deliveries can be active together. It verifies that another customer cannot open the same order, then waits for all 300 initial snapshots before starting 12 rounds of rider movement at five-second intervals. Each round sends 100 pings and expects all 300 streams to report the correct customer, rider, position, server ping timestamp and order-specific ETA. The simulated riders travel due north so the test can calculate distance independently from latitude. Latency runs from sending a ping to parsing the corresponding SSE frame on the test client. The test fails on missing or out-of-order movement, a latency of five seconds or more, a dropped connection or a missing delivery event. The default run covers a minute of movement and does not exercise the four-minute reconnect boundary.

Set the GitHub Actions WEBHOOK_SECRET repository secret for the evaluation environment before running the manual workflow. Repository maintainers can also start **Production tracking load test** manually from GitHub Actions on main after confirming Vercel is ready. The workflow runs against the live evaluation deployment and never runs automatically on pushes or pull requests.

### Ten-minute tracking endurance

Choose **120** rounds in the manual tracking workflow or run the command below against an authorized evaluation deployment.

```sh
BASE_URL=https://tomato-live-dispatch.vercel.app node tracking-load.js 120
```

The test uses the same authenticated streaming client as the browser. The clock starts after 300 customers have initial snapshots. It checks 120 rounds of movement for 100 riders, allowing three active orders per rider. Each customer must receive correct coordinates, timestamp and ETA for each ping, including around both four-minute stream renewals. All 300 must have a second subscription by round 49 and a third by round 97. The test checks that every subscription receives movement, each ended request lasted 235–250 seconds, each reconnection gap from EOF to the next valid snapshot is below five seconds, and every final delivery arrives. Gaps and ping-to-frame times are measured on the client.

### Thirty-minute tracking endurance

Choose **360** rounds in the manual production tracking workflow or run:

```sh
BASE_URL=https://tomato-live-dispatch.vercel.app node tracking-load.js 360
```

The timer starts after all 300 customers have received their first snapshot. Each of 100 riders sends a new position every five seconds for 30 minutes. The route length scales with the duration to keep destinations ahead of the riders. The runner checks all 108,000 customer movements, including timestamps and independent ETA calculations, and all 300 delivery events. It requires seven four-minute renewals per customer, records each renewal gap from EOF to the first snapshot, and checks that every subscription receives movement. The test uses three rider slots and the same streaming client as the dashboard. It creates persistent test records and consumes production resources.

## Release and recovery

Run `npm ci`, `npm run lint`, `npm test` and `npm run smoke` with Chrome installed. In a fresh checkout run `npm ci --omit=dev` and `npm run build`. The native JS release check parses the sources, starts private mode on temporary SQLite and checks assets, API documentation and readiness. It does not migrate a hosted database. See [engineering notes](ENGINEERING.md).

For private operation set EVAL_ENABLED=false. Pass tokens from a trusted provisioning service. The tracker holds credentials in memory. Support reads one authorized snapshot per question, accepts up to 256 characters and cannot change an order. Unsupported questions receive guidance. Estimates exclude traffic and preparation uncertainty.

Monitor GET /api/health for 503s, request failures and tracking read errors. Check dispatch separately for overdue jobs and queue retries. Health only verifies access to the orders table. Keep tokens, request bodies and precise coordinates out of monitoring.

Before an upgrade stop writes, use SQLite's online backup API or the sqlite3 shell's .backup command, encrypt the snapshot and test PRAGMA integrity_check on a separate restore. Keep the previous image and its matching configuration. For rollback stop the service, preserve the failed volume, restore into a fresh volume and start the previous image. Verify readiness and reconcile any post-snapshot orders and payments before reopening writes. For hosted deployments rehearse migrations on a separate Neon branch, keep a pre-release restore point and coordinate queue consumers with the schema version. Never replay payment mutations blindly.
