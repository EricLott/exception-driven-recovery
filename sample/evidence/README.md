# Local model pilot observations

The pilot used the installed Ollama `gemma3:4b` model, digest `a2af6cc3eb7fa8be8504abaf9b04e88f17a119ec3f04a3addf55f92841195f5a`. Each run used the same baseline source and invoice contract in a fresh local Git repository. Seven units at 230 cents each must cost 1,610 cents.

| Run | Change to proposal interface | User outcome | Incident duration | Input / output tokens |
| --- | --- | --- | ---: | ---: |
| [First run](model-pilot-2026-12-04T04-04-33-889Z.json) | Bounded list of full-file replacements | Escalated at the file-count gate | 27.381 s | 415 / 204 |
| [Second run](model-pilot-2026-12-04T04-05-59-203Z.json) | Explicit two-file maximum and instructions to omit neighbors | Escalated on an invalid candidate path | 5.187 s | 483 / 184 |
| [Third run](model-pilot-2026-12-04T04-06-43-671Z.json) | Legal file paths derived from the failing function and its imports | Recovered and replayed successfully | 5.846 s | 483 / 135 |

These engineering iterations changed the provider interface and may have benefited from a warm model. Run the fixed benchmark configurations for a comparable cohort. The local model reported token usage. The local endpoint charged no API fee.

A later [null-owner pilot](model-pilot-2026-12-04T04-12-41-147Z.json) exercised a return-expression interface. The model proposed optional chaining and reproduced the failing input in its regression assertion. The file gate, source grammar check, and TypeScript build passed. The proposed expression returned undefined when the contract required the queue owner. Validation rejected the patch after 4.255 seconds. The run used 342 input and 80 output tokens.
