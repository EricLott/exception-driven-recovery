# Architecture

This page describes the runnable local example. For Copilot triage and an existing repository's release process, see the [GitHub-native reference architecture](docs/github-reference-architecture.md).

The lab can keep a browser session waiting while a separate worker repairs a business operation. The browser owns the user deadline. The host owns the source, tests, policy and active release. Read-only operations can be replayed safely after reload.

```mermaid
flowchart LR
  UI[React business app] --> SDK[EDR SDK]
  SDK -->|filtered exception and SHA| O[Recovery orchestrator]
  O --> DB[(SQLite incident and repair history)]
  O --> I[Local or GitHub issue provider]
  O --> W[Isolated Git worktree]
  W --> L[Versioned symbol index]
  DB --> L
  L --> A[Repair provider]
  A -->|candidate and regression| V[Policy and validation]
  V --> S[Local staging instance]
  S -->|healthy| R[Active release]
  S -->|failed health check| P[Previous healthy release]
  O -->|SSE| SDK
  R --> UI
```

## Two clocks

```mermaid
stateDiagram-v2
  [*] --> Detected
  Detected --> Diagnosing
  Diagnosing --> Remediating
  Remediating --> Validating
  Validating --> Deploying
  Deploying --> Recovered
  Diagnosing --> Escalated
  Remediating --> Escalated
  Validating --> Escalated
  Validating --> Failed
  Deploying --> Failed
  state "Affected session" as session {
    [*] --> Recovering
    Recovering --> Reload: active before deadline
    Recovering --> Terminal: escalation or failure
    Recovering --> SLAExpired: deadline
  }
```

The worker can fail or escalate from any active state. The default session deadline is 120 seconds after detection. An expired session keeps its incident reference while its worker can still finish. The terminal deadline event appears in the same incident timeline as the later deployment. The host rechecks the wall clock on transitions, including when a timer ran late.

## Package contracts

| Boundary | Inputs and outputs |
| --- | --- |
| `packages/sdk` | Installs browser error and promise-rejection listeners and provides a React error boundary. The host supplies the incident transport and display callbacks. A saved session record survives a reload. |
| `packages/core` | Accepts an observed incident and source SHA. Provides a state machine, one worker per fingerprint, event notifications, issue providers and SQLite history. `createRecovery` accepts a runtime, localizer, issue provider and repair function. |
| `packages/repair` | Indexes source by version and content, scores stack locations, vector similarity and import relationships, and returns ranked source excerpts. An embedding provider supplies a name and `embed(text)`. A repair provider supplies candidate file contents, a declarative regression, cause, usage, risk and supporting evidence. |
| `packages/runtime` | Implements Git operations, positive file permissions, evidence scoring, compilation, tests, staging and promotion. Its release method accepts the in-process validation result for the same worktree and scenario. |
| `sample/application` | Contains the versioned TypeScript business operations. The trusted sample driver owns the request and business contract. The worktree contains the application and any previously accepted declarative regressions. |
| `apps/server`, `apps/console` | Compose the framework behind a loopback HTTP API. React uses Fluent UI v9. SSE invalidates the dashboard and wakes affected sessions. |
| `benchmarks` | Creates fresh runtime instances, invokes the same application and orchestrator, applies evaluator-only holdouts, and writes per-trial evidence. |

## Repair and deployment

1. Compile the sample. Serve operations from the active compiled modules. For calculation errors, a trusted business contract converts an incorrect result into a real exception. For known sample operations the server records its own exception before accepting a report.
2. Record the fingerprint with the deployed SHA. Identical occurrences join the same incident. A SQLite host lock excludes another live orchestrator for that directory. The host limits active repairs and queued incidents. A restart resumes work that had not started. It escalates uncertain attempts. If the approved candidate is already active, the host checks the original business contract before recording recovery.
3. Create a detached worktree at the incident SHA. Rank sources and package the observed input and business contract. The deterministic agent searches operator and property edits. A loopback model can propose a structured edit instead. Neither receives a shell or deployment capabilities. The application source is used for retrieval, with no training step.
4. Reproduce the failure. Enforce protected domains and the file allowlist. Check syntax against the restricted expression grammar. Run the generated regression against the original build. Apply the source patch, compile it, run the regression and run all existing tests, including regressions retained from prior releases.
5. Assign points for independent evidence. The weights are 15 for reproduction, 15 for a red regression test, 18 for a green regression test, 19 for existing tests, 12 for a successful build, 12 for localization and 7 for a small change. Autonomous promotion requires a score **above 0.90**. This score estimates the strength of evidence. Calibration against production failure probabilities remains open.
6. Commit the validated source and declarative test. Stage a new local instance, check it over HTTP and promote using a compare-and-swap Git ref. Commit the rollback marker and candidate ref together. Verify the prior artifact before treating rollback as complete. If verification fails, retain the marker and block more releases until restart or operator review.
7. Persist the result and notify sessions. A successful repair can supply a previous source image and a candidate for a later incident. The host validates every reuse.

The trusted application can pass a synchronous `validateCandidate` hook to run extra cases against compiled code. An `approveCandidate` hook can require review after the built-in gates pass. Each hook must return true to proceed. A trusted `stageInstance` adapter can supply the local staging instance, health probe and shutdown operation. These configuration choices are outside the repair protocol.

The default host runs one process per data directory. It retains incidents and audit events in SQLite, and release artifacts and refs in the local Git repository. A changed active SHA causes a competing promotion to fail. Production queueing, fleet rollout, session replay for writes and distributed lease recovery require separate designs.

### Local operator checks

- Read `/api/ready` before routing new incident work. Inspect `/metrics` for running and queued jobs, incident outcomes, and recovery duration. The dashboard lists a bounded recent history, with evidence fetched for the selected incident.
- Set `EDR_RELEASE_MODE=report-only` to stop before repair or `validate-only` to prepare evidence with promotion disabled. The default `local` mode exercises end-to-end recovery on the sample. The browser replays only an explicitly read-only operation after the server verifies the incident and exact active release.
- To rehearse a local restore, stop the lab before copying `incidents.sqlite`, `deployment/repository`, and `deployment/releases` from its data directory. Restore into a separate directory and run the same app and framework revision against it. Confirm the active SHA, incident history, and one repaired operation. The recovery restore test exercises this process.

The disposable staging drill uses a separate target release ledger and a tenant gateway. Its release adapter confirms the active artifact through the gateway before the orchestrator reports recovery. For remote targets, implement `confirmDeployment` against the traffic-serving target so a restart can distinguish an installed candidate from a release that actually serves requests. [Run disposable staging](staging/README.md)
