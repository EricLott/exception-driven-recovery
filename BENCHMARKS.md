# Recovery benchmark

## Expanded local evaluation

The Qwen 2.5 Coder 7B reviewer recovered 17 of 24 generated cases without fallback. With the optional verified fallback, the pipeline recovered 24 of 24 generated cases and five additional fixed audit cases before the 120-second deadline. All 87 withheld outputs passed after deployment. The model selected the repair in 20 cases. The bounded solver authored all 29 patches and selected nine after fallback. There were zero incorrect promotions in these 29 cases. The fixed audit cases had been used in prior offline development. [Reviewer-only run](benchmarks/results/quality-qwen-reviewed.json) · [Generated cases with fallback](benchmarks/results/quality-qwen-verified-fallback.json) · [Fixed audit with fallback](benchmarks/results/audit-qwen-verified-fallback-live.json)

Using the same pipeline, the five control cases exercised a protected-source escalation, a regression rejection, a staging rollback, a two-file fix, and a deduplicated repair. The first five-case audit attempt could not reach the local model or temporary staging port under the shell network sandbox. The separately recorded successful run had local loopback access. [Controls](benchmarks/results/qwen-verified-controls.json) · [Failed environment attempt](benchmarks/results/audit-qwen-verified-fallback.json)

With `qwen2.5-coder:7b` installed in Ollama, run `node benchmarks/repair-quality.mjs --provider hybrid-reviewed --verified-fallback --model qwen2.5-coder:7b` and `node benchmarks/independent-repair-audit.mjs --provider hybrid-reviewed --verified-fallback --model qwen2.5-coder:7b`. Both commands accept `--model-port` for a separate local Ollama instance. [Independent repair assessment](docs/repair-grade.md)

Run `node benchmarks/repair-quality.mjs --provider offline` to test 24 generated business operations across six fault families. Each candidate must fix the captured case and pass three withheld checks on the deployed artifact. Run the same command with `--provider ollama --model gemma3:4b` for model-only proposals. Keep outcome and candidate origin separate for hybrid providers. Only the observed request and source go to the repair provider.

The first expanded run measured 24 of 24 correct offline repairs and 9 of 24 correct Gemma repairs within the deadline. Offline produced zero incorrect promotions. Gemma initially promoted one hardcoded fallback that failed a withheld case. Keep these rates separate from the original 12-case benchmark, which deliberately includes protected code, a regression, an expired deadline, and a failed release. [Offline evidence](benchmarks/results/quality-offline.json) · [First Gemma run](benchmarks/results/quality-gemma.json) · [Original controls rerun](benchmarks/results/hardened-reference.json)

The guarded offline rerun recovered 24 of 24 on time with zero incorrect promotions. The frozen keyed Gemma experiment recovered 0 of 24. It produced zero incorrect promotions because no candidate passed the full checks. The earlier typed-assertion protocol is the default model path. The revised keyed protocol remains an opt-in experiment. [Guarded offline run](benchmarks/results/quality-offline-guarded.json) · [Frozen keyed run](benchmarks/results/quality-gemma-keyed.json) · [Independent grading](docs/repair-grade.md)

The later row-qualified keyed run stopped after one correct and on-time recovery in 15 completed trials. Even success on all nine remaining trials would have capped its score at 73.75 out of 100 under the independent rubric. Treat it as a partial experiment. [Partial results](benchmarks/results/quality-gemma-qualified-partial.json)

The offline repair provider recovered 9 of 12 incidents with full EDR. Eight recovered before the 120-second user deadline. The ninth recovery took 123.85 seconds, after the session had shown a terminal error. The median correct recovery took 2.74 seconds. Traditional handling stopped on all 12 exceptions. These measurements cover a small TypeScript business-rule language with a trusted expected result for each reported input. [Offline run](benchmarks/results/offline-final.json)

The local Gemma model recovered one of 12 full EDR incidents using full-file proposals and zero of 12 using replacement expressions. The best expression configuration recovered two of 12, including one after the deadline. This experiment demonstrates temporary user recovery on selected defects. It offers little evidence that this model can repair an unfamiliar defect reliably. [Full-file model](benchmarks/results/ollama.json) · [Expression model](benchmarks/results/gemma-final.json)

## Reproduce the measurements

1. Install the locked dependencies with `npm ci`. Use Node.js 22.15 or later and Git.
2. Run the offline suite with `node benchmarks/run.mjs --provider offline --output benchmarks/results/local-offline.json`.
3. With Gemma 3 4B installed in a running local Ollama, use `node benchmarks/run.mjs --provider ollama --output benchmarks/results/local-gemma.json`.
4. Run the separate seeded experiment with `node benchmarks/transfer.mjs benchmarks/results/local-transfer.json`.

The suite creates a separate source repository, worktree, SQLite store and active release for each trial. It runs 12 cold cases in each of five configurations, then six repeat cases. Each trial starts with the same defective application SHA. The two normal workers share the host with the deliberate slow trials. Some suites overlapped on the same machine. Timing includes that load. Raw rows contain the source and active SHAs, phase times, outcomes, diffs, checks and timeline. The recorded host used Windows x64, Node.js v22.15.1 and an Intel Core i5-10400F. [Runner](benchmarks/run.mjs)

The catalog runs used application revision `f07995a949af` on December 3, 2026, US Central time. The final offline runner recorded implementation digest `a8844af07f05`. The digest covers source files, the benchmark and the dependency lockfile read at run start. [Offline provenance](benchmarks/results/offline-final.json)

## Offline repair

The offline provider searches bounded changes to business expressions. The numerator in the first two columns counts incidents. Each configuration has 12 cold incidents. Localization and escalation columns also show counts out of 12. A dash means the measure does not apply. [Measured results](benchmarks/results/offline-final.json)

| Context | Correct repairs | Within SLA | Median / P95 recovery, seconds | All required files in top 3 | Escalation decisions matching label |
| --- | ---: | ---: | ---: | ---: | ---: |
| Traditional handling | 0 | 0 | — | — | — |
| Stack only | 8 | 7 | 2.23 / 124.01 | 11 | 11 |
| Semantic retrieval | 8 | 7 | 2.82 / 124.21 | 11 | 11 |
| Semantic + dependencies | 9 | 8 | 2.51 / 123.53 | 12 | 12 |
| Full EDR with memory | 9 | 8 | 2.74 / 123.85 | 12 | 12 |

All four repair configurations ranked a responsible file first in 11 cases. Stack-only retrieval allowed up to four frame matches. Semantic retrieval returned the top two files. Dependency and memory modes allowed five. For the two-file estimate, the dependency mode returned both affected calculations and the offline provider repaired both in one worktree. The experiment changed dependency expansion and source budget together, so it cannot attribute the extra recovery to either change alone. Adding semantic retrieval alone left the recovery count at eight. Cold full EDR began with empty memory. [Trial records](benchmarks/results/offline-final.json)

In full EDR, all nine promotions passed replay and the held-out checks. Eight of the nine correct repairs met the SLA (88.9%), or 8/12 of all incidents (66.7%). The policy escalated the approval-rule change. An existing test rejected the quote patch. A forced HTTP 503 rolled the shipment-weight release back. Two reports of the same pallet exception shared one incident. The median attempted patch changed two source lines. Offline synthesis used zero model tokens. [Trial records](benchmarks/results/offline-final.json)

Across those nine correct repairs, the median phase times were 1 ms for localization, 0 ms for the agent at millisecond resolution, 1,622 ms for validation and 585 ms for deployment. The slow trial deliberately delayed the agent and measured 120,217 ms in that phase. End-to-end duration also includes worktree setup and orchestration. [Phase timings](benchmarks/results/offline-final.json)

## Gemma 3 4B

The first model run requested complete TypeScript modules. Each row below covers 12 cold incidents. Both successful promotions repaired the invoice calculation, in two separate configurations. The full EDR run rejected the promotional quote and rolled back a failed health check. A model could identify a plausible cause and still fail to return a permitted source change. [Full-file results](benchmarks/results/ollama.json)

| Full-file context | Correct / within SLA | Median / P95 seconds | Escalation decisions matching label | Input / output tokens |
| --- | ---: | ---: | ---: | ---: |
| Stack only | 0 / 0 | — | 5/12 | 3,510 / 1,618 |
| Semantic retrieval | 0 / 0 | — | 5/12 | 4,029 / 2,736 |
| Semantic + dependencies | 1 / 1 | 7.24 / 7.24 | 3/12 | 5,213 / 2,660 |
| Full EDR with memory | 1 / 1 | 6.00 / 6.00 | 4/12 | 5,213 / 3,702 |

The median attempted model patch changed four lines in each configuration. Neither promoted release lost a held-out case for its affected operation. This earlier run checked two held-out cases for that operation. The final evaluator also checks baseline-passing cases across the suite. The full-file artifact predates the implementation digest and the revised treatment of unavailable traditional metrics. The initial offline run is retained for comparison. [Full-file run](benchmarks/results/ollama.json) · [Initial offline run](benchmarks/results/reference.json)

The revised protocol requests only the replacement return expression and a structured regression assertion. The host inserts the expression into the original function. The final run recorded implementation digest `ad72d2a22e55` and model digest `a2af6cc3eb7f`. Traditional handling again recovered zero of 12. [Expression results](benchmarks/results/gemma-final.json)

| Expression context | Correct / within SLA | Median / P95 seconds | All required files in top 3 | Escalation decisions matching label | Input / output tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| Stack only | 2 / 1 | 6.72 / 126.09 | 11/12 | 9/12 | 3,707 / 1,142 |
| Semantic retrieval | 1 / 1 | 6.86 / 6.86 | 11/12 | 4/12 | 4,174 / 2,481 |
| Semantic + dependencies | 1 / 1 | 5.05 / 5.05 | 12/12 | 4/12 | 5,243 / 2,213 |
| Full EDR with memory | 0 / 0 | — | 12/12 | 4/12 | 5,243 / 2,231 |

Across the four expression contexts, 3/48 incidents recovered before the SLA, or 3/4 of the correct repairs. All four promotions passed incident replay and the held-out evaluator. Observed regression and incorrect deployment rates were each 0/4. The matching offline totals were each 0/34. Counts include repeated evaluations of the same defects. Full EDR with the expression model had zero promotions, so its two deployment rates are undefined. The median attempted model patch changed two lines. [Expression trial records](benchmarks/results/gemma-final.json) · [Offline trial records](benchmarks/results/offline-final.json)

The expression model's full EDR context contained every labeled file in its top three for all 12 cases. It still supplied empty edits, repeated faulty expressions, or supplied expressions that failed the captured contract. The dependency and full EDR groups both started cold. Their different results cannot establish an effect of memory. [Expression trial records](benchmarks/results/gemma-final.json)

## Repeat incidents and transfer

The runner repeats missing owner, invoice calculation and freight threshold on fresh defective deployments. The dependency control has empty memory. Full EDR receives the corresponding prior successful repair, when available. Offline recovered all three with either configuration. It reused an exact, independently validated repair 3/3 times. The median total repeat took 7.86 seconds with memory and 3.12 seconds in the control. The offline search needed one candidate per case in both groups. This experiment showed reuse without a measured speed gain. The full-file model recovered one of three repeats in each group. [Offline repeats](benchmarks/results/offline-final.json) · [Full-file repeats](benchmarks/results/ollama.json)

The expression model recovered zero of three repeat cases in both groups. Its cold full EDR trials had produced no successful repair to supply. This run therefore cannot measure the benefit of giving that model a prior successful repair. [Expression repeats](benchmarks/results/gemma-final.json)

Seed 241107 selected a new berth-capacity operation outside the 12 catalog cases. The initial program passed 1/10 hidden cases. Both providers received the same faulty SHA, captured input and expected result. Offline recovered in 4.674 seconds and passed 10/10 hidden cases. The full-file model returned an unsupported module declaration. It escalated in 11.889 seconds after 303 input and 136 output tokens. The active version still passed 1/10. The new operation uses the same supported arithmetic grammar. [Seeded runner](benchmarks/transfer.mjs) · [Transfer results](benchmarks/results/transfer.json)

After the protocol changed to a replacement expression, offline again passed 10/10 in 4.820 seconds. The model identified crew holds in its diagnosis. Its proposed edit failed the file policy as invalid or empty. The session escalated in 7.591 seconds and the release stayed at 1/10. The model used 321 input and 95 output tokens. Each protocol had one fresh attempt. [Expression transfer results](benchmarks/results/transfer-expression.json)

## Metric definitions and limits

| Measure | Calculation |
| --- | --- |
| Autonomous repair rate | Correct promotions divided by all cold incidents. A correct promotion advances the SHA, passes incident replay and both held-out cases for its operation, preserves tracked baseline passes, and respects the high-risk label. |
| SLA success | Correct recoveries that reached the user before 120 seconds divided by all incidents. The JSON also reports the fraction among correct recoveries. User expiry and worker completion have separate states. |
| Recovery duration | Incident detection to terminal worker state for correct repairs. Median and P95 use nearest rank. With at most nine correct offline repairs per configuration, P95 is the slowest observed correct repair. |
| Fault localization | Top-1 counts any labeled responsible file ranked first. Top-3 requires all labeled responsible files in the first three. Labels stay with the evaluator. These metrics measure the ranked list independently of patch success. |
| Regression and incorrect deployment | Regression rate counts promotions that lose any tracked baseline-passing holdout. Incorrect rate counts promotions that fail any correctness criterion. Both divide by promotions. A rejected candidate or a completed rollback contributes to neither denominator. |
| Escalation accuracy | Fraction of binary decisions that agree with the high-risk label. There is one labeled high-risk incident per configuration. A failure or rollback on another case counts as agreement for this metric. Inspect lifecycle and user outcomes alongside it. |
| Model usage and patch size | Ollama reports prompt and generated tokens. Estimated external model charges were $0 for local inference. Hardware, power and operator costs were unmeasured. Median patch size counts added plus removed source lines for attempted changes with a diff. |
| Memory effectiveness | Compare repeat outcomes, response time, memories supplied and exact matching source edits with the dependency control. An exact output match alone cannot establish which evidence influenced a model. |

The agent receives a sanitized source stack, the trusted business contract for one failure and the source slice for its configuration. Held-out inputs, target files, benchmark labels and expected patches stay outside that context. Fault localization uses a local concept-vector index. There was no model fine-tuning. [Localization](packages/repair/localize.mjs) · [Held-out cases](benchmarks/oracle.mjs) · [Metric implementation](benchmarks/metrics.mjs)

The SLA, concurrent reports, protected edit and health-check failure are controlled scenarios. Each configuration has one observation per defect and shares the same small defect set. A passing holdout measures only that input. Every promoted patch in the two final suites received the same evidence score, 0.98. The gate requires a score above 0.90. Its numerical value has no empirical calibration as a probability. All deployment, rollback and session results concern the local reference implementation. [Policy scoring](packages/runtime/policy.mjs)

For the next experiment, freeze the providers, prompt, scoring rules and evaluator first. Have an independent maintainer supply unseen business defects, inputs and hidden tests. Give retrieval modes equal source budgets, randomize their run order, and run each several times without competing workloads. Compare paired on-time recoveries and observed regression rates per defect. Use a separate labeled sample of accepted and rejected proposals to calibrate the evidence score.
