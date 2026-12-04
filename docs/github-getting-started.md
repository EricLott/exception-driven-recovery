# Try the GitHub integration pattern

Start with a synthetic failure in a repository you control. The goal is to trace one issue through triage, a tested fix, and a reported release outcome. Use your existing release path when you reach staging.

## 1. Run the local example

Follow the README and run **Missing account owner** with EDR disabled, then enabled. Open the incident timeline after recovery. Try **Staging health failure** to see the local worker restore the previous release. No GitHub account or cloud deployment is needed for either exercise. [Run the demo](../README.md#2-trigger-the-same-exception-twice)

## 2. Map one service in your repository

Review the sample profile with a maintainer. Identify how to map a deployed release to its source commit, who owns the service, which checks already run, and how a staging deployment and rollback are recorded. Keep the pilot in `observe` mode while you verify these facts. A manual release is a valid starting point. [Example profile](../config/github-edr.profile.example.json)

## 3. Hand one synthetic incident to Copilot

In a disposable repository with Copilot cloud agent enabled, open a GitHub issue using the sample below and assign it to Copilot. Replace every placeholder with a fact from that repository. If release mapping or reproduction is missing, use the issue to document the gap and route it to the owner. [GitHub instructions for assigning an issue](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-on-github)

```text
Title: [EDR demo] Account owner is missing
Service and environment: Accounts / disposable staging
Observed release and verified source revision: <release ID and commit>
Expected behavior: Return the queue owner for an unassigned account.
Observed behavior: Reading the missing owner raises a TypeError.
Synthetic input: Account owner is null. Queue owner is "West desk".
Reproduction: <maintainer-approved command or steps>
Allowed scope and required checks: <approved profile reference>

Investigate and describe the cause. If reproduction succeeds, open a draft PR
with a small change and a regression test. Record what failed on the original
revision and what passed on the candidate. List any validation you could not
run. Keep release approval and deployment with the service owner.
```

## 4. Use the release path you already have

| Existing setup | Staging exercise |
| --- | --- |
| Manual release | Ask the release owner to verify the candidate and record the staging revision, health result, and rollback outcome on the issue. |
| GitHub Actions | Use the repository's established validation and staging workflows. Approve Copilot-triggered workflow runs where required. Link the deployment to the issue. |
| External pipeline | Use the existing release interface. Have the release owner record its run ID and outcome, or use an authenticated adapter that reports the same evidence. |

Call the exercise complete when you can follow the issue to the exact patch, evidence, and healthy staging release. Repeat it with a failed health check. Confirm that the previous healthy release is restored, or that the process stops for the release owner when rollback is unavailable. [GitHub workflow approval](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/troubleshoot-cloud-agent) · [Reference architecture](github-reference-architecture.md)
