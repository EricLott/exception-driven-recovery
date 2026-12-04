# Security and isolation

This repository is a single-user, loopback research environment. Run it with synthetic business data on a machine you control.

## Boundaries enforced by the host

- The public listener binds to 127.0.0.1. It validates the HTTP Host and Origin, rejects cross-site requests, and requires JSON for writes. Browser reports for a known operation must match a failure already observed by the host at the reported SHA. Unregistered browser failures receive an incident reference and escalate.
- The SDK and host filter error names, messages and stack frames. The host keeps source locations and allowlisted runtime context. It drops free-form browser state. The sample's reproduction inputs and business contracts are trusted synthetic fixtures. A new application needs a specific redaction and retention policy for those inputs, model outputs, and source diffs.
- The agent receives a diagnostic package. The offline provider evaluates expressions in a restricted interpreter. The language model receives a bounded JSON request through loopback with no tools, command runner or file interface. The host provides source excerpts and eligible previous repairs. Treat model responses as untrusted.
- Every repair begins in a detached Git worktree. The host checks the exact file allowlist, protected domains, unchanged imports and public declarations, a restricted TypeScript syntax tree, the regression, the compiler output and the test suite. The runtime checks source integrity when binding a release to a Git revision. Application source cannot change policy, tests, repository configuration or deployment commands through the patch protocol.
- The sample can deploy a limited set of business expressions. Authentication, authorization, secrets, deployment settings and database schemas are outside the permitted scope. A proposal confidence value cannot authorize deployment.
- The stage listens on a temporary loopback port. A local Git ref records the active release. Failed post-promotion health checks restore the previous ref. Competing workers cannot replace a newer active revision.
- The release guard follows dependencies of protected business rules and blocks repairs that add the captured string result as a literal. The service can report incidents or validate candidates with deployment disabled. Browser replay requires a declared read-only operation, a matching incident and candidate, and the exact active release.

## Operational limits

An OS user with access to the workspace can edit the framework, local database, Git repository and configuration. Git worktrees and the JavaScript VM are components of the constrained local runtime. Executing general code, installing agent-generated dependencies or accepting arbitrary project build scripts requires a separate operating-system sandbox, resource controls and review.

The trusted set includes Node, Git, TypeScript, installed application dependencies, the host, and any selected local model service. The lab stores local SQLite and source history on disk. It has no multi-user authorization, fleet deployment, encrypted history or remote telemetry service.

Issue creation is local by default. The optional GitHub adapter uses the repository named in `EDR_GITHUB_REPOSITORY` and the process environment's `GITHUB_TOKEN`. Enable it only for an approved issue target. It submits an outage reference, source revision and lifecycle updates. GitHub documentation describes the target's Issues write permission. [GitHub Issues API](https://docs.github.com/en/rest/issues/issues#create-an-issue)

The default test and benchmark paths use the local issue provider. GitHub integration tests use an injected HTTP transport. No real GitHub issue is needed for the demo.
