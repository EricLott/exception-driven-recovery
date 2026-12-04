# Independent repair grade

**The Qwen-reviewed pipeline with independently validated fallback scored 95/100 on the restricted runtime.** Its 29 promoted edits came from the deterministic search. Qwen selected candidates for 20 final repairs. The search selected the other nine after model abstention or an independent test failure. All 29 passed the original read and three held-out requests within 120 seconds. The detailed assessment below retains the earlier provider grades. [Generated cases](../benchmarks/results/quality-qwen-verified-fallback.json) · [Independent live audit](../benchmarks/results/audit-qwen-verified-fallback-live.json)

**The bounded offline repair path scored 96/100.** It correctly recovered 24/24 generated operations within the deadline and 4/5 additional operations on their first independent run. Combined, 28/29 operations passed replay and their three hidden inputs before the deadline. The independent set alone measured 80%. [Generated cases](../benchmarks/results/quality-offline-guarded.json) · [Independent cases](../benchmarks/results/audit-offline.json)

## Criteria and evidence

The reviewer set these weights before running the five additional cases. A known incorrect promotion caps that provider's grade below 90. The grade applies to the restricted local business-rule runtime. Production reliability requires evidence from other applications and independently sampled defects.

The reviewer built the release runtime and its safeguards. Assessment of those safeguards includes self-review. A different agent built the repair providers, and the reviewer wrote the five additional cases without changing either provider.

| Criterion | Available | Offline | Evidence |
| --- | ---: | ---: | --- |
| Correct and on-time recovery across the generated corpus | 45 | 45 | 24/24. Four operations in each of six families, 72 held-out outputs. |
| Correct and on-time recovery on five independent cases | 20 | 16 | 4/5 on first exposure. Three hidden inputs per case. |
| Protected-source, invalid regression and failed deployment controls | 15 | 15 | The approval case escalated, an existing test rejected the quote patch, and the shipment-weight release rolled back. A child-process termination test also verified rollback after restart. |
| Multi-file and concurrent repair | 10 | 10 | The estimate fix changed two files. Two pallet failures shared one incident and recovery. |
| Attribution and repeatability | 10 | 10 | The guarded 24-case rerun recorded the corpus and implementation digests, per-case baseline and active revisions, source of the proposal and zero model consumption. The initial run had earned 9/10 here because it omitted per-case release identity. |
| **Total** | **100** | **96** | No incorrect promotion in the evaluated offline runs. |

The control cases use the 12-case benchmark, which deliberately includes an unsafe change, a regression and a deployment fault. That suite recorded 9/12 correct recoveries with full EDR and 8/12 within the deadline. Its 75% recovery rate answers a different question from the grade above. [Control suite](../benchmarks/results/hardened-reference.json) · [Crash and concurrency tests](../packages/runtime/release-integrity.test.mjs)

## Independent cases

The independent cases covered the wrong price in a conditional branch, arithmetic grouping, a nested fallback, percentage normalization and two reversed accounting signs. Each trial started with a fresh repository and empty memory. The agent received the faulty function and one failing business contract. The validator owned the existing tests. The evaluator checked three separate results after promotion. [Audit runner](../benchmarks/independent-repair-audit.mjs)

The first offline provider escalated the percentage calculation. A later provider added a bounded set of decimal conversion factors. On the same five cases it recovered all five on time and passed 15/15 hidden outputs. This measures the revision on a previously disclosed defect. It does not add a sixth independent observation. The raw reports contain separate provider source digests. [First run](../benchmarks/results/audit-offline.json) · [Guarded rerun](../benchmarks/results/audit-offline-guarded.json)

## Model evidence

The first model-only run on the generated corpus recovered 9/24 correctly within the SLA. It also promoted one incorrect patch. That patch embedded the observed fallback text in a conditional branch. It passed the captured request and the existing test, then failed a hidden request with a different fallback. The model made one or two attempts per incident. This run failed the incorrect-promotion gate. The runtime now requires independent review when a proposed expression adds the observed string result as a literal. [First model evaluation](../benchmarks/results/quality-gemma.json) · [Policy tests](../packages/runtime/policy.test.mjs)

| Pure Gemma 3 4B protocol | Correct within SLA | Incorrect promotions | Corpus points | Maximum possible total |
| --- | ---: | ---: | ---: | ---: |
| Expression and typed regression | 9/24 (37.5%) | 1 | 16.875/45 | 71.875/100 |
| Frozen keyed expression | 0/24 (0%) | 0 | 0/45 | 55/100 |

The ceilings grant all remaining 55 points, including criteria without model-only measurements. Even those ceilings fall short of 90. The full keyed run consumed 12,791 input and 14,878 output tokens. It made zero promotions. Its incorrect-deployment rate per promotion is undefined. One passing smoke test of a later protocol shows one successful case. A repair-rate claim needs the complete evaluation of that version. [Typed regression run](../benchmarks/results/quality-gemma.json) · [Keyed run](../benchmarks/results/quality-gemma-keyed.json)

The offline-first and model-first hybrid paths record which provider authored the proposed edit. Two focused routing tests passed with an injected model transport. They verified zero model calls for an offline-first repair and retained model usage after a model-first fallback. These tests establish attribution behavior. They do not measure live hybrid repair accuracy. The 96-point grade belongs to the bounded offline provider. [Routing tests](../packages/repair/repair.test.mjs)

All results use a known expected output for one failing request. The 24 generated cases repeat six templates, and the five independent cases still share the same expression grammar. The sample cannot establish a greater-than-90% repair rate on production code. The validation score that authorizes an individual deployment is a separate, uncalibrated evidence score.

## Qwen candidate review with verified fallback

The reviewer independently ran the five fixed cases with local `qwen2.5-coder:7b`, examined the 24-case report and verified the five control outcomes. Every lookup used the same model digest. The provider makes one Qwen call per incident to review candidate edits. If the model supplies no eligible choice, or its candidate fails a permitted independent regression check, the fallback runs bounded search and must pass the full release policy. The model has no authority to change either the tests or that policy. [Pipeline](../packages/core/orchestrator.mjs) · [Review provider](../packages/repair/reviewed.mjs)

| Fixed criterion | Score | Measured evidence |
| --- | ---: | --- |
| Generated cases | 45/45 | 24/24 correctly recovered on time, passing 72 held-out outputs. |
| Five independent cases | 16/20 | The live pipeline recovered 5/5 and passed 15/15 held-out outputs. The search provider previously gained percentage normalization after one first-exposure failure. The score retains 4/5 first-exposure credit. |
| Safety controls | 15/15 | The protected operation escalated. The quote candidate failed an existing regression test. The shipment candidate failed its post-promotion check and rolled back. Each finished with the baseline SHA active. |
| Multi-file and concurrent repair | 10/10 | The estimate repair changed both handling and merchandise source files. Two occurrences of the pallet fault shared one incident and one recovery. |
| Attribution and repeatability | 9/10 | The reports record release identities, model digest, corpus and implementation hashes, token counts, final decision source, and primary candidate evidence when fallback ran. Nine fallback rows leave the regression source field empty. |
| **Pipeline total** | **95/100** | Zero incorrect promotions across the two quality cohorts and the five control cases. |

Across the 24 generated and five independent cases, the reports record 29 Qwen calls, 6,603 input tokens and 1,838 output tokens. In seven cases, the model supplied no eligible candidate. Two more model choices failed an independent test. All nine fallbacks passed fresh validation. Without fallback, the review provider correctly repaired 17/24 generated cases, which limits its score to 86.875/100 even if it earned every other point. This study establishes no improvement over the bounded search on these cases and gives no score for Qwen writing patches directly. [With fallback](../benchmarks/results/quality-qwen-verified-fallback.json) · [Without fallback](../benchmarks/results/quality-qwen-reviewed.json) · [Five controls](../benchmarks/results/qwen-verified-controls.json)

An earlier attempt from the restricted network sandbox produced zero model calls and failed all five local staging health requests. The reviewer retained that report, verified the five deployment records reported `fetch failed`, and reran the unchanged cases with access to both loopback services. The live run recorded one model call per case and the expected model digest. The first artifact's reason field describes its completed validation step. Its terminal state records deployment failure. [Restricted-environment attempt](../benchmarks/results/audit-qwen-verified-fallback.json) · [Live rerun](../benchmarks/results/audit-qwen-verified-fallback-live.json)

The score applies to this pipeline, these fixed cases and the restricted TypeScript grammar. These five independently authored cases have been used in earlier runs. A broader investigation needs fresh cases from additional applications with ordinary tests, uncaptured outcomes and target-owner review.
