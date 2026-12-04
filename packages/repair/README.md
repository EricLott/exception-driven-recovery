# Source diagnosis and repair providers

Use Node 22.15 or later. The default offline provider uses the project's TypeScript dependency. It generates operator substitutions, field substitutions, and guarded fallbacks from the observed input. It can combine two edits across files. It tests each proposal with a bounded expression interpreter. The trusted validation engine then compiles and tests the proposed source separately.

## Run the local model

1. Start Ollama on the same computer with a local model installed.
2. From the repository root, run `node sample/run-model-pilot.mjs calculation gemma3:4b`.
3. Open the JSON file printed by the command. It includes the incident duration, token counts, policy decisions, Git revisions, and replay result.

The pilot sends the sanitized exception, captured business contract, ranked code, and eligible history to the loopback chat endpoint. The model receives no tools. It supplies a replacement return expression for each edit and a typed regression assertion. The host derives allowed paths from the source call graph, inserts each expression at the parsed source location, and validates the entire resulting file. Local model requests have zero metered API fees. Electricity and hardware costs are unmeasured. A missing token count stays null. See the [Ollama chat API](https://docs.ollama.com/api/chat).

## Extend the diagnostic engine

Pass `createLocalizer({ embedding })` an object with `name` and `embed(text)` returning a numeric vector or a promise of one. The built-in embedding combines identifier words and business synonyms using feature hashing. The index key includes the source revision and a content hash. The localizer creates embeddings only for retrieval modes. It indexes pure business functions and can inspect ordinary TypeScript classes, methods, named functions, and variable-bound functions without executing them. Ranked symbols include source spans and a bounded code excerpt for ordinary TypeScript.

Pass `proposeRepair(context, { provider })` an object with `propose(context)`. It returns a proposal with `edits`, `regression`, `rootCause`, `evidence`, `confidence`, `risk`, and `usage`. The built-in provider names are `offline` and `ollama`. New provider implementations are trusted host code. Keep tool-enabled or remote adapters behind a separate process boundary if integrating them.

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
