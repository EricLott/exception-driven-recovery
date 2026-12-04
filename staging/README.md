# Disposable staging

Run the staging drill to exercise the reference release adapter with a synthetic dispatch service. It uses a local Docker Engine, a cached Node 22 image, and loopback HTTP. It runs no cloud deployment and uses no production data or credentials.

1. Install the workspace dependencies with `npm ci`. Start the local Docker Engine. Make a `node:22-bookworm-slim` image available in the selected Docker context.
2. Run `node staging/run-disposable.mjs`. On Windows it selects `desktop-linux`. On Linux it selects `default`. Use `--context` for another explicitly approved local engine.
3. Open the JSON evidence path printed by the drill. The runtime proposes the repair within a nonroot, network-disabled container. The service serves the selected compiled artifact from a separate container. The repair incident remains in **Deploying** until the external staging route confirms the approved revision and the repaired operation.

The drill tests distinct tenant credentials, an approval signed by a separate stage process, lease takeover from one control worker to another, a stale worker rejection, and actual read traffic after the active application container stops. It copies the live release ledger and serves traffic using the restored copy. The signing process represents a synthetic release owner for this test. Run state stays under `.edr-stage/`, which is ignored by Git. The drill stops its own containers, child processes, and HTTP receivers on completion.

The Docker Engine, release controller, and worker processes share one physical machine. This setup can test a worker or application container failure. Recovery from loss of the entire machine and the identity and audit controls of an adopter's actual environment require separate evidence. [Enterprise grading](../docs/enterprise-grade.md)

Use the [staging operations guide](operations.md) to run the readiness monitor and configure tenant credentials for this reference target.
