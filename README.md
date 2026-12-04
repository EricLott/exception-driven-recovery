# Exception-Driven Recovery

Run `npm start` from this directory with **Node 22.15 or later and Git** on your path. On first launch, the script installs the locked dependencies, builds the React console and initializes a local Git repository and SQLite database. Open [the recovery console](http://127.0.0.1:4173).

## Try one operation

1. Select **Open application → Missing account owner**. Turn **Enable EDR** off and select **Run operation**. The application stops on the null owner.
2. Select **Return to operation**, turn **Enable EDR** on and run the same operation. The recovery screen shows the incident and the remaining time. After promotion the page reloads, repeats the read-only request and displays **West desk**.
3. Open **Incident overview**. Select the incident to inspect timing, confidence, risk, source changes and the audit trail.

Successful changes persist in the local application. Repeating a repaired operation returns the corrected result immediately. To start a fresh lab, stop that server, set `EDR_DATA` to a new directory and run `npm start`. Each lab keeps its own incident history and deployed versions.

![The dashboard after the missing account owner repair, with the actual incident timeline](docs/incident-overview.png)

The browser also records a terminal incident reference when the deadline expires. [View an affected browser session during recovery](docs/session-recovery.png)

## What runs

The sample operations handle accounts, dispatch, warehouse inventory, freight and invoices. A failed operation can start a local worker. The worker checks out the deployed source, locates the fault, proposes an edit, generates a regression assertion, compiles and tests the candidate, and promotes a healthy release. A recovery deadline applies independently to each incident's user experience.

| Select this operation | Exercise |
| --- | --- |
| Missing account owner | Null reference and fallback |
| Carrier code unavailable | Undefined property |
| Invoice extension | Incorrect arithmetic caught by a business contract |
| Incomplete inventory response | Missing API response data |
| Warehouse location format | Keyed manifest and legacy array format |
| Freight threshold | Equality at a boundary |
| Consolidated order estimate | Two faulty imported functions |
| Approval threshold | Protected approval-policy source |
| Delayed reconciliation | A real wait past the configured SLA |
| Promotional quote | Candidate passes the incident case and breaks an existing case |
| Duplicate receiving failures | Repeated reports share one repair |
| Staging health failure | Injected HTTP 503 after promotion and automatic rollback |

The default agent searches a bounded set of TypeScript edits locally. The optional Ollama provider uses a local language model. Both use the same worktrees, validation, policy and deployment engine. The optional issue provider creates and updates a GitHub issue for an outage. The default provider keeps issue history in SQLite.

## Run the checks

| Command | Purpose |
| --- | --- |
| `npm test` | Unit and runtime integration tests |
| `npm run build` | Type-check and build the React console |
| `npm run test:browser` | Launch a separate lab and test real browser sessions |
| `npm run benchmark` | Run the offline comparison in five configurations |
| `node scripts/showcase.mjs` | Populate a running lab with four real recovery outcomes |
| `node benchmarks/run.mjs --provider ollama` | Run the same comparison with a locally installed Gemma 3 4B model |
| `node benchmarks/transfer.mjs` | Test both providers on a seeded operation outside the demo catalog |

The browser suite uses Microsoft Edge when available on Windows. On other systems install the Playwright Chromium binary with `npx playwright install chromium`. A loopback-capable environment is required for browser tests and staging health checks.

Each benchmark prints its result file under a new `.edr-bench/` directory. Use `node benchmarks/run.mjs --output path/to/results.json` to select another file.

## Configuration and extensions

Use environment variables to change the port, data directory, recovery deadline, issue provider or repair provider. The server binds to IPv4 loopback. A local Ollama server at port 11434 must already have the model installed to use the language-model option. The framework has no cloud deployment adapter. [Configuration example](config/local.example.env)

Framework packages expose an SDK, issue adapters, diagnostic and embedding providers, repair providers, a policy and validation runtime, and an orchestrator. The demo composition lives under `apps/` and the application under `sample/`. The checkout is suitable for reuse and extension under the MIT license. [Architecture and extension contracts](ARCHITECTURE.md) · [Repair provider guide](packages/repair/README.md) · [Security boundaries](SECURITY.md)

The evaluation reports independently checked deployments, session outcomes and failures. Read the benchmark results before interpreting the dashboard's recovery rate as evidence about new defects. [Measured results](BENCHMARKS.md)
