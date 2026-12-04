# Exception-Driven Recovery

**Can a broken request recover while the user is still waiting?**

This local demo app teaches exception-driven recovery (EDR) with 12 sample failures and a recovery console.

[Open the interactive tour](https://ericlott.github.io/exception-driven-recovery/) · [Run the lab](#2-trigger-the-same-exception-twice) · [Read the measured results](#what-the-experiment-found) · [Plan a GitHub pilot](docs/github-getting-started.md)

## 1. Try the interactive tour

Choose a failure and run it with EDR on or off. Follow what the browser shows while a simulated repair succeeds, fails validation, runs past the deadline, or rolls back. The tour uses illustrative timing. You can also open `docs/index.html` from a local clone. [Launch the tour](https://ericlott.github.io/exception-driven-recovery/)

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

Try **Duplicate receiving failures** in the local app to see two reports share one repair. [All 12 demo operations](sample/catalog.mjs) · [Validation and policy](ARCHITECTURE.md#repair-and-deployment)

## What the experiment found

| Configuration | Correct repairs | Within 120 seconds |
| --- | ---: | ---: |
| Traditional exception handling | 0/12 | 0/12 |
| Full EDR with offline repair | 9/12 | 8/12 |
| Full EDR with Gemma 3 4B, full-file proposals | 1/12 | 1/12 |
| Full EDR with Gemma 3 4B, expression proposals | 0/12 | 0/12 |

The offline agent searches a small set of TypeScript business-rule edits. Its median correct recovery took **2.74 seconds**. On a separate berth-capacity defect, it passed **10/10 hidden cases** after repair. The local model escalated that case. These results measure a small, controlled set of business rules with a trusted expected result for each reported input. [Benchmark methods, all five configurations, and raw results](BENCHMARKS.md)

A newer local pipeline recovered **29/29 business-rule cases within 120 seconds**, with zero incorrect promotions in those cases. The bounded solver authored every patch. Qwen selected the patch in 20 cases, and the solver chose the patch after a verified fallback in nine. Separate controls escalated a protected edit, rejected a regression, and rolled back a failed release. [Independent repair assessment](docs/repair-grade.md)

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

Two reviewers scored the **disposable enterprise staging profile 92/100** using a synthetic dispatch service on one Docker host. The drill passed signed release approval, tenant isolation, a worker takeover, post-failover request replay, and live release-ledger restore. It measured 80 authenticated reads during the restore drill. Whole-host recovery, customer workloads, and independent operation of audit and release controls still need a target-specific pilot. [Staging assessment](docs/staging-enterprise-grade.md)

Start an enterprise pilot in observation mode. Let the service owner review triage and repair proposals before using the existing release process. Before expanding deployment authority, verify durable queues and worker coordination, tenant and credential isolation, approval and audit controls, and rollback under load. Measure incorrect promotions and recovery within the user deadline on incidents outside the demo catalog. [Enterprise integration and failure cases](docs/github-reference-architecture.md)

[Repair evaluation](docs/repair-grade.md) · [Enterprise readiness assessment](docs/enterprise-grade.md)

Use the [disposable staging drill](staging/README.md) to test signed approvals, tenant-scoped requests, worker takeover, and replay through the deployed version on a local Docker Engine.
