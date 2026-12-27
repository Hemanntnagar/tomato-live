# Tomato Live release checklist

The customer surface is a single native HTML tracker backed by Fastify. SQLite uses an R-tree and dispatch thread. Hosted requests use Neon and queue callbacks. Both share JWT ownership checks, snapshot formatting and batched SSE. Support classifies two intents locally. Keep those boundaries and the illustrated route.

Baseline on Node 24 passed four tests in 2.54 seconds. A failed bind left the original harness waiting indefinitely.

- Critical [x] Isolate test data, bound startup, require expiring identities, protect private responses.
- High [x] Distinguish private startup from offline failure, clear dismissed token fields and guard against stale submissions, stop closed streams.
- High [x] Add CI checks for authorization, support scope, browser journeys and local release packaging.
- Medium [x] Improve contrast, navigation, progress semantics and order-specific support.
- Medium [x] Add readiness, bounded shutdown, release and recovery procedures.
- Low [ ] Measure field performance and validate hosted behavior in authorized staging.

Release blockers include client pricing, mock settlement, external identity provisioning, public evaluation write volume and unverified hosted recovery.

## Changes and verification

The implementation keeps the Fastify service, dual storage engines and native browser client. Authentication is shared by rate limiting and route authorization. The tracker now distinguishes a private installation from a failed demo, exposes keyboard panning and ends subscriptions at completion. The local intent model has a restricted vocabulary and an unsupported response. Its only input beyond the question is one authorized snapshot. It cannot issue mutations or contact an external model. English phrasing outside its vocabulary can be missed.

The API documentation now declares UTF-8. Chrome previously failed to parse the bundled JavaScript even though the HTTP status was 200. Browser checks now require a rendered endpoint and working return navigation.

The dependency audit initially reported two moderate findings through Queue. The lockfile now shares minimatch 11.0.22 with the Swagger dependency tree. The production audit returned zero findings. The override crosses a major version, so exercise queue routing in staging before release and remove it when the upstream dependency supports a patched release.

The release workflow checks formatting, syntax, isolated API tests, Chrome and production-only startup before building Docker. Formatting and syntax checks provide limited static coverage. There is no comprehensive type check, Lighthouse run, assistive technology audit or cross-browser matrix. The local Docker daemon was unavailable. CI itself, external monitoring, database restore, cloud migration, real traffic and hosted queue behavior remain unverified.

## Decision

Suitable for isolated evaluation. Hold commercial launch pending a trusted price source, settlement and refund rules, identity provisioning, limits on public test writes, retention and staging validation. Keep EVAL_ENABLED off outside disposable evaluation environments. See the README for setup, configuration changes and rollback.

## Final local results

Node 24.22.1 passed all six tests in 5.59 seconds including teardown. The integration test used the three-second socket drain window and exited successfully. Chrome passed tracking and documentation checks at widths of 320, 390, 768, 900, 1360 and 1600 CSS pixels. The same run recorded LCP of 36, 36, 72, 36, 128 and 36 ms respectively on loopback, one sample per viewport without network throttling. These measurements cannot establish field performance. The private-mode login error and credential reset passed. A fresh production-only installation passed the release check.
