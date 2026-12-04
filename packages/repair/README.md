# Source diagnosis and repair providers

Use Node 22.15 or later. The default offline provider searches for edits in the restricted TypeScript expression language. It can change an operator, restore operand order or grouping, reverse conditional branches, correct a field, guard a missing value, or include an omitted numeric field. It can also apply fixed decimal unit conversions to individual numeric terms. It can combine two operator changes in one function or two local edits across files. The search has a 4,096-replay limit. The trusted validation engine compiles the selected proposal and runs independent tests before any promotion.

## Run the local model

1. Start Ollama on the same computer with a local model installed.
2. From the repository root, run `node sample/run-model-pilot.mjs calculation gemma3:4b`.
3. Open the JSON file printed by the command. It includes the incident duration, token counts, policy decisions, Git revisions, and replay result.

The pilot sends the sanitized exception, captured business contract, ranked code, and eligible history to the loopback chat endpoint. The model receives no tools. By default it supplies a replacement expression, source path, and regression assertion. The wrapper checks that the assertion exactly matches the trusted capture. It records the model's diagnosis and self-estimate. The host derives allowed paths from the source call graph, inserts each expression at the parsed source location, and validates the entire resulting file. Local model requests have zero metered API fees. Electricity and hardware costs are unmeasured. A missing token count stays null. See the [Ollama chat API](https://docs.ollama.com/api/chat).

The experimental `ollama-keyed` provider requests only a capture ID and return expression for a single reachable file. Multi-file edits name their paths. The wrapper binds the reply to the original source revision and observation and generates the declarative regression. It supplies the available input fields with their `row.` qualifier and can explain a rejected bare identifier or type cast during a retry. The execution grammar stays the same. Both protocols record `modelProtocol` and `regressionSource`.

The model gets up to two requests within a shared 90-second inference budget. The expression interpreter replays a proposed edit on the original captured input. If the edit fails that replay, the model can revise it once using the actual result. Independent validation cases stay with the host. The proposal records the outcome of each round and sums reported tokens across rounds. A transport failure can make the total unknown. A passing replay proves one observation only.

Choose `provider: 'hybrid'` to try the bounded search first and use the local model when the search finds no matching edit. The returned `repairSource` identifies which strategy generated the proposal. An offline success makes zero model requests. Compare hybrid, offline and pure model results separately.

Choose `provider: 'hybrid-model-first'` to try inference first. If the model returns a matching proposal, the host receives that proposal for independent validation. If the model fails or supplies no matching edit, the bounded source search starts from the original source. The result retains model usage, replay history, and a fallback reason. Use `repairSource` to tell which strategy supplied the returned patch.

Choose `provider: 'hybrid-reviewed'` for model selection among solver-generated patches. The solver can continue searching for up to 256 more replays after its first match, within the 4,096-replay budget. It keeps up to four candidates that match the original input and behave differently on unlabeled variations of that input. These variations help remove duplicates. They provide no expected results. The reviewer receives the operation name, candidate source changes, and field-change effects that distinguish those candidates. Pass optional `contractIntent` to the localizer from trusted application configuration to describe the normal business rule. The reviewer compares options and selects a candidate or asks for human review. An invalid response, unavailable reviewer or abstention supplies no patch. A single-candidate review is recorded separately from a choice among multiple candidates. If the search finds zero candidates, the model can generate a proposal through the usual assertion protocol.

A selected candidate has `repairSource: 'offline'` and `decisionSource: 'ollama'`. The selection record contains candidate IDs, change digests, the decision, and the model's reason. Model selection cannot modify the candidates or change the host's validation or deployment policy. Record this provider separately from pure model generation.

For a separate local Ollama service, set `modelPort` in the trusted provider options. All inference providers connect to the literal host `127.0.0.1`. The default port is 11434. An operator can start a separate service with process-scoped `OLLAMA_MODELS` set to an ignored workspace directory, `OLLAMA_HOST` set to its loopback address, and `OLLAMA_NO_CLOUD=1`. Acquire model weights from the approved registry before starting production-shaped trials and record the exact installed digest. [Ollama configuration](https://docs.ollama.com/faq)

### Local selection pilot

On December 4, 2026, five proposals ran in sequence with Qwen2.5-Coder 7B on an RTX 3060. The workspace-only model digest was `dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364`. Each rule first failed its captured contract in the compiled TypeScript runtime. A selected patch then had to pass that contract and two separately held inputs. These were proposal checks in memory. They did not measure deployment or user recovery time.

| Rule | Provider | Decision | Two held inputs | Proposal time | Input / output tokens |
| --- | --- | --- | --- | ---: | ---: |
| Allocate crates | Reviewed | Abstained between two fields | No patch | 71.796 s, cold | 268 / 66 |
| Count unshipped bundles | Pure model | Rejected mismatched regression assertion | No patch | 5.467 s | 695 / 298 |
| Count unshipped bundles | Reviewed | Selected the second of two candidates | 2 passed | 1.476 s | 292 / 71 |
| Count available rack spaces | Pure model | Replaced addition with subtraction | 2 passed | 2.513 s | 334 / 134 |
| Count available rack spaces | Reviewed | Approved the sole candidate | 2 passed | 1.149 s | 218 / 57 |

The bundle and rack rules were fresh. Their trusted descriptions stated the ordinary business purpose. The crate rule repeated an earlier ambiguity check without a description. On that same rule, the first Gemma 3 4B review protocol selected the wrong field and failed both held inputs (15.490 s, 262 / 48 tokens). Its revised review protocol abstained (11.995 s, 273 / 10 tokens). The model authored the subtraction in the pure-model run. In the reviewed runs the solver authored each option. This small pilot leaves broad repair effectiveness to the independent benchmark.

## Extend the diagnostic engine

Pass `createLocalizer({ embedding })` an object with `name` and `embed(text)` returning a numeric vector or a promise of one. The built-in embedding combines identifier words and business synonyms using feature hashing. The index key includes the source revision and a content hash. The localizer creates embeddings only for retrieval modes. It indexes pure business functions and can inspect ordinary TypeScript classes, methods, named functions, and variable-bound functions without executing them. Ranked symbols include source spans and a bounded code excerpt for ordinary TypeScript.

Pass `proposeRepair(context, { provider })` an object with `propose(context)`. It returns a proposal with `edits`, `regression`, `rootCause`, `evidence`, `confidence`, `risk`, and `usage`. The built-in provider names are `offline`, `ollama`, `ollama-keyed`, `hybrid`, `hybrid-model-first`, and `hybrid-reviewed`. New provider implementations are trusted host code. Keep tool-enabled or remote adapters behind a separate process boundary if integrating them.

The agent receives the observed operation, input and expected result from the registered runtime business contract. The framework requires an independent contract for a new operation. Benchmark labels, control switches, validation suites and evaluator-only paths remain outside the proposal interface. Validation accepts one or two changes to permitted, pure business functions. Class and method localization is diagnostic-only in this reference runtime.

## Interpret recovery memory

The store retrieves validated prior repairs for the same operation. The localizer provides only prior edits with the same source text as a currently ranked file. Each proposal reports `memoriesProvided`. `memoryMatchIncidentId` records an exact match between a proposed patch and the complete patch from a prior verified repair. The offline provider also reports `memoryHit` when it selects and successfully replays the saved edit. For a language model, `memoryHit` is null because the model's reliance on the supplied history is unknown.

## TypeScript integration

This example uses imports relative to the repository root. The application adds a volume check and a single-file deployment limit. The trusted hooks can veto a proposal after the built-in checks pass. Both hooks must return `true` synchronously to continue.

```ts
import { createLocalizer, lexicalEmbedding, proposeRepair, type RepairProvider } from './packages/repair/index.mjs';
import { LocalIssues, type IssueProvider, type LocalIssue } from './packages/core/issues.mjs';
import { type RuntimeOptions } from './packages/runtime/index.mjs';
import { stage } from './packages/runtime/staging.mjs';

export const localizer = createLocalizer({ embedding: lexicalEmbedding });
export const issues: IssueProvider<LocalIssue> = new LocalIssues();
export const model: RepairProvider = {
  propose: context => proposeRepair(context, { provider: 'ollama', model: 'gemma3:4b' }),
};

export const options = {
  directory: '.edr/shipping',
  stageInstance: stage,
  validateCandidate: ({ runCase }) => {
    runCase({ operation: 'palletUnits', input: { pallets: 3, unitsPerPallet: 20 }, expected: 60 });
    return true;
  },
  approveCandidate: ({ files }) => files.length === 1,
} satisfies RuntimeOptions;
```

Save the example as `provider-example.mts` in the repository root to check your adapter.

```sh
npx tsc --noEmit --strict --target ES2022 --module NodeNext provider-example.mts
```
