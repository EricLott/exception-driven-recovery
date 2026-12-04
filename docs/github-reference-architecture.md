# GitHub-native EDR reference architecture

Use GitHub to follow an incident from the first exception to the release outcome. Use Copilot to triage, reproduce, and propose a repair. Keep release authority in the repository's existing delivery system. Start with one service and add capabilities as the service owner verifies them. This is a proposed integration for adopters. The runnable example uses a local repair provider and stages builds on a local HTTP listener.

## Compare the integration paths

| Path | Good fit | Trade-off |
| --- | --- | --- |
| GitHub Issues and manual handoff | An old repository with manual releases, fragile tests, or incomplete ownership records | Copilot can help investigate. A person records validation and release evidence. |
| Copilot and GitHub Actions | A service that already builds and deploys through Actions | GitHub can connect the issue, PR, checks, and environment. Confirm the repository's Copilot and Actions settings before assuming unattended execution. |
| Copilot with an external pipeline | A service that relies on another CI/CD system, an on-premises runner, a release board, or a vendor tool | GitHub tracks the work. An owner-controlled adapter requests or records a release and correlates the authoritative result. |

Use the same incident record for all three paths. Select the path per service or environment. A monorepo can have several profiles and a shared release target. GitHub Actions supports reusable workflows and deployment environments. The required-reviewer feature depends on repository visibility and plan. [Reusable workflows](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows) · [Deployment environments and plan limits](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/review-deployments)

## Define the minimum contract

| Record | Required evidence |
| --- | --- |
| Incident | Tenant and service, environment, observed release ID, normalized failure fingerprint, first and last occurrence, and a restricted evidence reference. Preserve an unknown release as unknown. Scope deduplication to the tenant, service, environment, release, and fingerprint. |
| Repository profile | Approved target repository and service owner, release-to-source mapping, repair scope, trusted validation entry points, delivery mode, health check, rollback owner, and allowed replay operations. Approve profiles outside the repair PR. |
| Candidate | Linked incident and PR, observed source revision, candidate revision, changed paths, reproduction and regression evidence, and named check results. Reset relevant checks and approvals after the candidate or policy changes. |
| Release request and receipt | Stable request ID, environment, expected currently active release, approved candidate revision and artifact digest when available. Record the pipeline run or operator, final deployed release, observed health result, and rollback result when required. |

An exception collector or existing monitoring adapter can open the incident. Attach a trace reference and map deployment metadata to the source revision through the build or release system. A version string by itself does not establish that mapping. Keep production payloads in the restricted system of record. The issue should contain a filtered summary and a pointer that respects existing access controls. [OpenTelemetry version attributes](https://opentelemetry.io/docs/specs/semconv/resource/#version-attributes)

## Choose an adoption level

1. **Observe.** Link exceptions to a release, group recurring failures, and collect likely owners. Missing release mapping still permits triage and blocks a release request.
2. **Propose.** Reproduce a benign application fault and open a draft PR within the approved scope. Run the repository's supported checks. Mark unavailable checks as pending or blocked. Hold promotion when a required check lacks evidence.
3. **Stage with approval.** Submit a verified artifact to the established staging path. Require health evidence. Rehearse rollback. Use a recorded operator handoff where deployment is manual.
4. **Promote under service policy.** Require the service owner's release controls. Consider limited automation only after a pilot measures on-time recovery, incorrect promotion, and rollback. Keep protected changes on the service's normal review path.

Use the [example profile](../config/github-edr.profile.example.json) as a discussion starter. It is an illustrative data contract with no executable fields and no associated runtime parser in this demo. An adopter should validate its schema, reject unknown fields, and resolve the named checks through an owner-managed registry. Keep actual repository and environment configuration in the adopter's controlled system.

## Give Copilot a clear role

For repositories with Copilot cloud agent enabled, the first pilot can use a maintainer-assigned synthetic issue. Where eligible, Copilot cloud automations can classify issues or suggest labels and priorities. GitHub currently documents those automations for private and internal repositories. Another option to evaluate separately is an explicitly installed GitHub Agentic Workflow with narrow issue outputs. Check account, repository, and workflow approval settings before automating any handoff. [Assign an issue to Copilot](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-on-github) · [Copilot automation eligibility](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/manage-rationale-confidence-approvals) · [GitHub Agentic Workflows](https://docs.github.com/en/copilot/concepts/agent-capabilities/agent-powered-workflows-and-operations/about-github-agentic-workflows)

Copilot can investigate ordinary application faults, suggest the owning team, propose tests, and explain results. Its issue confidence describes its recommendation. Enforce deployment decisions through independent checks and approvals. Copilot PR workflows can also require a maintainer to approve the run. Budget for this wait in the pilot. [Copilot agent permissions and workflow approval](https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/risks-and-mitigations)

## Keep authority outside the repair

| Identity | Authority |
| --- | --- |
| Incident bridge | Write the approved incident fields and correlations in the selected repository. Verify inbound webhooks and scope events to the expected installation and repository. |
| Copilot | Read the approved context and prepare or update a draft PR. Give it only the issue and source actions required for the task. |
| Validator | Evaluate the candidate without deployment credentials. Obtain expected results and required checks from trusted sources. Treat unknown checks as blockers when required. |
| Release system | Promote the reviewed artifact through the existing controls. Confirm the currently active release immediately before deployment. Record the receipt and health outcome. |
| Application runtime | Decide what users see and which operations can safely replay. Confirm the healthy release and enforce the user deadline independently. |

Treat issue bodies, labels, PR text, source, build logs, and model output as data. Use an authenticated source for authorization. Give candidate validation a separate identity and workspace. Run privileged deployment from a protected ref and trusted artifact. Do not run candidate code with production credentials. Where the target supports it, use workload identity with short-lived credentials. [Webhook validation](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) · [Secure use of Actions](https://docs.github.com/en/actions/reference/security/secure-use) · [OpenID Connect](https://docs.github.com/en/actions/concepts/security/openid-connect)

The service owner can stop automated incident handling or promotion independently. For incidents that affect live traffic, prefer a verified rollback or existing feature flag when it can restore service sooner. Continue diagnosis after mitigation. Preserve the incident and its evidence for review.

## Handle failure and time separately

| Failure | Expected response |
| --- | --- |
| Duplicate or out-of-order event | Verify and deduplicate deliveries. Fetch the authoritative state before advancing a release. Correlate callbacks to the full request, environment, and candidate. |
| New release lands during repair | Keep validating the original evidence for diagnosis. Cancel promotion against the stale release. Reproduce and revalidate against the current release before retrying. |
| Pipeline response is lost | Query the existing request before issuing a retry. Treat a timeout as an unknown deployment outcome. Keep competing promotions for that target on hold until the release state is reconciled. |
| Health fails or rollback is unavailable | Use the existing rollback procedure when it is verified. Confirm the restored release and its health. If recovery cannot be confirmed, pause promotion and alert the release owner. |
| Browser deadline expires | Show the incident reference and end the wait. The worker can keep running. Replay only approved operations in sessions still eligible to resume. If write status is uncertain, check the outcome before allowing a retry. |

At scale, use a durable incident and release ledger, worker leases, and queues with bounded retry. Serialize promotion by deployment target. Use quotas and separate credentials per tenant. Track detection, handoff, validation, approval, rollout, and browser time separately. Monitor duplicate attempts, incorrect promotions, and rollback time as well as repair success. Keep GitHub as a view of the incident and release evidence. Reconcile against the system that actually serves traffic. [GitHub deployment status API](https://docs.github.com/en/rest/deployments/statuses)

## Validate the design before connecting a service

Run the same synthetic scenario through the local demo, then through a disposable adopter repository or test environment. Test duplicate reports, missing release mapping, a changed release during repair, a missing required check, stale approval, lost callbacks, a failed health check, and an expired browser session. Include one manual release and one automated release. A successful PR and a green pipeline alone do not establish user recovery. Verify the active revision and one read-only replay.

[Human getting-started guide](github-getting-started.md) · [Agent instructions](../AGENTS.md) · [Measured limits of the local demo](../BENCHMARKS.md)
