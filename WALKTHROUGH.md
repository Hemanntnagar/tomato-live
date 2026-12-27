# Tomato Live · Five-minute API walkthrough

## Open with this

“When a restaurant marks a paid order ready, I save the status and dispatch job together. The worker finds the closest online rider who has a spare slot. It assigns that rider and removes the job in one transaction. The customer gets live snapshots over a single HTTP stream. Let me show what happens when two orders compete for the last slot.”

## Run the demo

From the project directory with Node 24, run `npm ci` once if dependencies are missing. Then run **`npm run walkthrough`**. It starts Fastify on a temporary loopback port, signs mock payments, calls real HTTP endpoints and tears down its private SQLite database. No secrets or running server needed. Open [walkthrough.test.js](walkthrough.test.js) beside the terminal.

| What appears | What to say |
|---|---|
| Nearest rider A assigned | A is at pickup. B is about 1.1 km away. The first order takes A’s only slot. The timer measures polling after READY returns. |
| One waiting, wrong pickup blocked | Two more orders become ready together. Only one gets B. The other stays queued. B gets HTTP 403 trying to pick up A’s order. |
| ETA 501 → 126 seconds | We sent a new GPS position. Both frames came through the same customer stream. |
| Delivered, ETA 0 | The customer stops seeing coordinates. A can now take the waiting order without another restaurant request. |

## Show the code in this order

1. [app.js](app.js) · Search for `transitions`. A signed payment gates restaurant acceptance. POST /api/orders/:id/status with `{"status":"READY"}` schedules automatic assignment. READY describes the food. A populated rider_id proves assignment. Riders discover work via GET /api/riders/:id/orders.
2. [dispatch.js](dispatch.js) · Show `nearest` and `tick`. SQLite’s R-tree narrows the search to a box. Haversine distance cuts off at 5 km and ranks candidates by distance to pickup. A ping must be less than 60 seconds old. One order consumes one slot. Count READY and PICKED_UP assignments plus unexpired open offers.
3. [store.js](store.js) and [schema.sql](schema.sql) · Show BEGIN IMMEDIATE locally and dispatch_job in PostgreSQL. The order lock protects one order. The shared advisory lock serializes competing dispatch decisions across orders. The guarded update only fills an empty rider_id on READY. A duplicate callback sees no job after commit. A rollback leaves the job available.
4. [tracking.js](tracking.js) · Show formatSnapshot and stream. GET /api/orders/:id/track checks ownership before streaming. SSE fits one-way updates. Riders POST GPS separately. Polls run about every 450 ms plus read time and batch within 25 ms. Reconnects get current state. At 16 km/h each kilometre takes 225 seconds. Before pickup add both travel legs and 120 seconds. Stale GPS makes ETA null.

## Questions to rehearse

**What if nobody qualifies?** Keep the job and retry after one second locally or two seconds via the hosted queue. A rider beyond 5 km remains ineligible. A rider going offline after assignment needs operator intervention. Automatic reassignment would need a handoff policy, especially after pickup.

**Why retain offers?** Some workflows require confirmation. Explicit `"dispatch":"offer"` reserves a slot for 30 seconds. Expiry rotates candidates. The integration test races 20 accepts and expects one success. Default automatic assignment skips that wait.

**How do you know it handles 50,000 orders a day?** That averages 0.58 orders per second. Meal peaks and GPS traffic matter more. For example, 2,000 riders pinging every five seconds generate 400 writes per second. Run `npm test` to show the SQLite burst case with 50,000 completed records and 100 jobs across 50 two-slot riders. It advances the worker clock manually. It proves slot accounting under that fixture. It cannot predict production latency.

**What would you measure next?** Replay peak traffic with concurrent GPS writes and streams. Measure READY-to-assignment p50, p95 and p99 for orders with supply, queue age for unmatched orders, lock waits and GPS-to-screen delay. Investigate the shared dispatch lock first if waits grow. Before launch, test queue failure and recovery in staging, add reconciliation for overdue jobs, and compare straight-line ETA with actual road travel.

**What did you verify locally?** Nine tests passed. A separate PostgreSQL 16 single-user check assigned one job and returned a two-second retry for the next job at capacity. Hosted queue delivery and concurrent PostgreSQL traffic remain unverified. The hosted deployment needs the updated schema and code before demonstrating this flow there.
