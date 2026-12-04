# Exception-Driven Recovery

**Can a broken request recover while the user is still waiting?**

This local demo app teaches exception-driven recovery (EDR) with 12 sample failures and a recovery console.

A shipment arrives without a carrier code. The app crashes while reading the missing field. With EDR, the same failure can start a repair while the browser shows a countdown. If the repair passes validation and the release is healthy, the browser reloads and retries the read-only request.

[Take the two-minute tour](#1-predict-the-outcome) · [Run the lab](#2-trigger-the-same-exception-twice) · [Read the measured results](#what-the-experiment-found)

## 1. Predict the outcome

Choose a case below. Read the prediction, then open the answer. You can try each case in the local lab.

<details>
<summary><strong>The patch fixes the reported quote but changes the price on an existing quote. Should it ship?</strong></summary>

**Reject the patch.** The generated regression test passes. An existing test fails, so the active release stays in place. Try **Promotional quote** and open the incident’s **Evidence** tab to find both results.

</details>

<details>
<summary><strong>Two customers hit the same exception at the same time. How many repairs start?</strong></summary>

**One.** When both reports have the same exception fingerprint and deployed commit, they join one incident. Both browser sessions can reload after that repair. Try **Duplicate receiving failures** and check the occurrence count.

</details>

<details>
<summary><strong>The countdown reaches zero while the repair is still running. What happens next?</strong></summary>

**The user sees a terminal error with an incident reference. The repair continues.** A late repair can help future requests. The expired session keeps its terminal message. Try **Delayed reconciliation** and watch the browser and incident timeline with the default 120-second deadline.

</details>

<details>
<summary><strong>The build passes every test, but the promoted release returns HTTP 503. Which version serves the next request?</strong></summary>

**The previous healthy release.** The deployment engine rolls back. Try **Staging health failure** and compare the active commit before and after the attempt.

</details>

## 2. Trigger the same exception twice

Install **Node.js 22.15 or later** and **Git**. The first launch installs locked dependencies and builds the console.

```sh
git clone https://github.com/ericlott/exception-driven-recovery.git
cd exception-driven-recovery
npm start
```

1. Open the local console. Select **Open application**, then **Missing account owner**. [Open the console on port 4173](http://127.0.0.1:4173)
2. Turn **Enable EDR** off and select **Run operation**. The request stops at the exception.
3. Select **Return to operation**, turn EDR on and run the same request. The recovery view displays the incident reference and time remaining. After validation and promotion, the browser reloads and shows **West desk**.
4. Open **Incident overview**. Use **Source changes** to see the edit and **Evidence** to see the validation checks.

<details>
<summary>See the recovery screen and incident timeline</summary>

![The recovery screen with the incident reference, current state, and countdown](docs/session-recovery.png)

![The incident overview after a real repair, with the sequence from detection through promotion](docs/incident-overview.png)

</details>

Repairs persist. To repeat the first failure after it is fixed, stop the server, set `EDR_DATA` to a new directory and run `npm start` again. [Configuration example](config/local.example.env)

## 3. Follow the repair

The browser has a deadline. The repair follows the repository's existing tests, approvals, and release process. In the local lab, the offline agent proposes the fix. In the GitHub reference design, Copilot takes that role.

![Two paths after an exception. The browser waits for a healthy release, then can reload and retry. If its deadline expires, it shows an incident reference and the repair can continue. The repair path goes from triage and proposal through tests and approval to staging and a release decision.](docs/recovery-flow.svg)

[Local state diagrams](ARCHITECTURE.md) · [GitHub reference architecture](docs/github-reference-architecture.md)

<details>
<summary><strong>Why does the regression test need to fail first?</strong></summary>

A test that already passes on the deployed version gives no evidence that it captures the exception. The lab reproduces the failure, checks that the new test fails on the original code and passes on the patch, then runs the existing tests. The host also checks the permitted files, source grammar, build, and evidence score before promotion. [Validation and policy](ARCHITECTURE.md#repair-and-deployment)

</details>

<details>
<summary>Find all 12 scenarios</summary>

| Operation | What to inspect |
| --- | --- |
| Missing account owner | Fallback for a null owner |
| Carrier code unavailable | Fallback for a missing property |
| Invoice extension | Business contract catches incorrect arithmetic |
| Incomplete inventory response | Cached value replaces missing API data |
| Warehouse location format | Keyed manifest and legacy array format |
| Freight threshold | Equality at a boundary |
| Consolidated order estimate | Two faulty imported functions |
| Approval threshold | Protected code requires review |
| Delayed reconciliation | The session expires before the worker finishes |
| Promotional quote | An existing test rejects a candidate |
| Duplicate receiving failures | One repair for two reports |
| Staging health failure | An injected HTTP 503 triggers rollback |

</details>

## What the experiment found

| Configuration | Correct repairs | Within 120 seconds |
| --- | ---: | ---: |
| Traditional exception handling | 0/12 | 0/12 |
| Full EDR with offline repair | 9/12 | 8/12 |
| Full EDR with Gemma 3 4B, full-file proposals | 1/12 | 1/12 |
| Full EDR with Gemma 3 4B, expression proposals | 0/12 | 0/12 |

The offline agent searches a small set of TypeScript business-rule edits. Its median correct recovery took **2.74 seconds**. On a separate berth-capacity defect, it passed **10/10 hidden cases** after repair. The local model escalated that case. These results measure a small, controlled set of business rules with a trusted expected result for each reported input. [Benchmark methods, all five configurations, and raw results](BENCHMARKS.md)

## Run the checks or extend the lab

| Command | Purpose |
| --- | --- |
| `npm test` | Unit tests and runtime integration tests |
| `npm run build` | Type-check and build the console |
| `npm run test:browser` | Test the session flow in a separate local lab |
| `npm run benchmark` | Compare five offline repair configurations |
| `node benchmarks/run.mjs --provider ollama` | Repeat the comparison with local Gemma 3 4B |
| `node benchmarks/transfer.mjs` | Run the separate seeded transfer experiment |

For browser tests, use Microsoft Edge if the Windows test configuration detects it. Otherwise, run `npx playwright install chromium` before `npm run test:browser`. Both the Gemma benchmark and the transfer experiment require Ollama running on `127.0.0.1:11434` with `gemma3:4b` installed. [Provider setup](packages/repair/README.md)

The server listens on loopback. The default issue provider stores incidents locally. The optional local model proposes edits. The host controls validation, staging, and deployment. [Architecture](ARCHITECTURE.md) · [Security](SECURITY.md) · [Provider guide](packages/repair/README.md) · [Contributing](CONTRIBUTING.md) · [MIT license](LICENSE)

## Try EDR with an existing GitHub repository

Start with a synthetic issue and let Copilot triage it. Keep the repository's own tests, approvals, and release steps. The guide covers manual releases, GitHub Actions, and external pipelines. This repo provides the local demo and a sample adoption profile. [Human getting-started guide](docs/github-getting-started.md) · [GitHub reference architecture](docs/github-reference-architecture.md)

### Production readiness

The architecture has clear boundaries for separating incident intake, repair workers, validation, and release control. The implementation runs on one local host, uses SQLite, and limits automatic repair to a small set of TypeScript business expressions. The benchmark covers a small set of synthetic failures. It provides evidence about those repairs and user recovery times. Enterprise throughput, failover, and safety on unfamiliar production incidents remain unmeasured.

Start an enterprise pilot in observation mode. Let the service owner review triage and repair proposals before using the existing release process. Before expanding deployment authority, verify durable queues and worker coordination, tenant and credential isolation, approval and audit controls, and rollback under load. Measure incorrect promotions and recovery within the user deadline on incidents outside the demo catalog. [Enterprise integration and failure cases](docs/github-reference-architecture.md)
