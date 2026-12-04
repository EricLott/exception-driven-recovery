# Isolated staging adapter

Pass the ID of a locally installed Linux Node image to the stage factory. `context` must resolve to a local Docker named pipe or Unix socket. The adapter uses the selected image by digest, creates a new container for the staged release and closes it after the health checks. The local default continues to use its loopback HTTP stage.

```js
import { createRuntime } from './packages/runtime/index.mjs';
import { createDockerStage, openDockerArtifact } from './packages/runtime/docker-stage.mjs';

const docker = { context: 'desktop-linux', imageId: approvedImageId };
const runtime = await createRuntime({ directory: stageData, stageInstance: createDockerStage(docker) });
try {
  const artifact = runtime.activeArtifact();
  const node = await openDockerArtifact(docker, artifact, [trustedSmokeCase]);
  try {
    if (!(await node.health())) throw new Error('Target health check failed.');
    const value = await node.invoke(trustedReadOnlyCase);
    const facts = node.evidence();
  } finally {
    await node.close();
  }
} finally {
  await runtime.close();
}
```

1. The trusted stage callback receives `(invoke, smokeCases, artifact)`. The artifact contains the candidate SHA, base SHA, restricted TypeScript source, compiled modules and a SHA-256 digest of the serialized bundle. Existing two-argument callbacks remain valid.
2. A target operator must independently authorize the target, revision and digest. The adapter recompiles the source and compares both the emitted modules and digest before creating the container. It sends only validated JavaScript, the release identity and the declared test inputs over standard input. Use synthetic or appropriately redacted inputs.
3. The container has a nonroot user, read-only root filesystem, no user mounts, no external network, no Linux capabilities, no privilege escalation, and bounded memory, CPU and process count. Startup checks inspect the actual container and probe the OS from the same worker. The worker must be able to read its base system and must receive `EROFS` on a scratch write.
4. `invoke(test)` runs a declared operation against the loaded compiled modules and asserts its expected result. A failed contract rejects the request. `evidence()` returns the observed container identity, image, active bundle and isolation facts. Always call `close()` to remove the instance by its immutable Docker ID.

The Docker client and daemon remain trusted administrative components. Application-level logical failover between two containers on one daemon shares a physical host. The adapter isolates compiled application execution. A repair provider needs its own isolation boundary. [Executable integration test](docker-stage.test.mjs)
