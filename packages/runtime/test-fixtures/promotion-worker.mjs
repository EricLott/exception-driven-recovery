import { createRuntime } from '../index.mjs';
import { stage } from '../staging.mjs';

// Integration fixture: pause after the provisional ref is durable, while the
// post-promotion HTTP check is still outstanding. The parent ends this process.
process.once('message', async ({ options, scenario, proposal, diagnostic }) => {
  try {
    const runtime = await createRuntime({ ...options, async stageInstance(app, tests) {
      const instance = await stage(app, tests);
      let probes = 0;
      return { ...instance, async health() {
        if (++probes === 2) {
          process.send({ afterRefSwitch: true });
          await new Promise(() => {});
        }
        return instance.health();
      } };
    } });
    const attempt = await runtime.begin();
    const accepted = await runtime.validate(attempt, scenario, proposal, diagnostic);
    if (!accepted.ok) throw new Error(accepted.reason);
    await runtime.deploy(attempt, scenario, accepted);
  } catch (error) {
    process.send({ error: String(error.message) });
  }
});
