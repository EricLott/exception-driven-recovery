# Contributing

1. Install Node 22.15 or later and Git. Run `npm ci`.
2. Add the smallest fixture or test that shows the behavior you want to change. Keep evaluator cases in `benchmarks/`. The model input must come through the diagnostic context builder.
3. Run `npm test` and `npm run build`. For a session or dashboard change, run `npm run test:browser`. On a machine without a supported browser, install Chromium with `npx playwright install chromium`.
4. For a change to localization, repair, policy or promotion, run the benchmark and include the configuration, evidence, and differences in outcomes. A failed repair is a result worth reporting.

Use generated or public business data. Keep SQLite databases, runtime repositories, credentials and downloaded model weights out of contributions. The MIT license covers contributions to this repository.
