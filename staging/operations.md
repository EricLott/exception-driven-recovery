# Local staging operations

## Observe readiness

1. Start the EDR service with `npm start`. Start a separate local HTTP receiver that accepts JSON and returns a 2xx response after it records an alert. The automated drill supplies its own disposable receiver.
2. Set the source, receiver and monitor data directory, then start the monitor. Replace the example receiver port with the actual local port.

   ```powershell
   $env:EDR_MONITOR_SOURCE = 'http://127.0.0.1:4173'
   $env:EDR_ALERT_RECEIVER = 'http://127.0.0.1:9012/alerts'
   $env:EDR_MONITOR_DATA = '.edr-monitor'
   node apps/server/readiness-monitor.mjs
   ```

3. Deduplicate receiver deliveries by the `Idempotency-Key` header. The body contains an event ID, UTC epoch milliseconds, a readiness reason and a firing or resolved state. The monitor polls every two seconds after each observation. It sends on a transition. A receiver failure retains the event and its original ID in SQLite. Restart with the same directory and endpoints to resume delivery.
4. Run `node node_modules/@playwright/test/cli.js test --config=playwright.config.ts tests/browser/operations.spec.ts` to exercise actual queue saturation, retry after a receiver failure, monitor restart, and delivery of the resolved event. [Recorded drill](../benchmarks/results/enterprise-alert.json)

The outbox holds up to 64 events per endpoint pair. When full, the monitor counts deferred samples. It samples the latest status again when space becomes available. A brief transition between polls can go unseen. Alert delivery is at least once for events in the outbox. Off-host alert routing, escalation schedules and on-call acknowledgement require a separate monitoring integration.

## Call the tenant gateway

1. Construct `startTenantGateway({tenants,directory,release})` with a distinct loopback backend for each tenant. Each tenant has an `id`, an `issuer` and `principals`. Give each principal a distinct high-entropy token and a `reader` or `operator` role. To restrict direct access to a staging receiver, configure a separate random `backendToken` and require `acceptBackendRequest(req,expectedToken)` on every receiver route. Keep secrets out of logs and source control.
2. Build the exact request path and serialize its body once. Use `gatewayHeaders` for every request. The helper signs the tenant, issuer, principal, method, path, body digest, nonce and issuance time. Only the proof crosses the wire. The gateway accepts proofs within 60 seconds of its clock and rejects a reused nonce across restarts.

   ```js
   const path = '/tenants/north/api/ready';
   const headers = gatewayHeaders({
     tenant: 'north', issuer: 'stage-north', principal: 'viewer',
     token: viewerToken, method: 'GET', path
   });
   const response = await fetch(gateway.origin + path, { headers });
   ```

3. Use the tenant prefix for health, readiness, metrics, dashboard, incident detail and status streams. Append `/issue` to an incident detail path to read its issue. A reader can inspect those surfaces. An operator can also invoke an operation and submit an incident report. The gateway verifies the backend's report-only or validate-only release mode before forwarding a report.
4. For promotion, send `POST /tenants/<tenant>/promotions` with a JSON object containing a `ticket`. The ticket is an opaque, 64-character lowercase hexadecimal reference. The trusted release adapter must check the ticket, tenant, principal, approved artifact and evidence. The gateway persists a one-use ticket claim before calling the adapter. Reconcile an interrupted request with its recorded request ID before issuing another ticket.

The gateway returns a request ID and records authenticated mutation attempts in its local SQLite audit. The release coordinator separately verifies signed approvals and its audit checkpoint. Use the same protected gateway directory across restarts. Protect the directory and credentials with the operating system. The staging gateway listens on `127.0.0.1` and accepts only its documented API routes. [Gateway](gateway.mjs) · [Release coordinator](release-control.mjs) · [Gateway checks](../tests/unit/staging-gateway.test.mjs)
