import type { BusinessCase, JsonValue } from '../repair/index.mjs';
import type { ReleaseArtifact, RunCase, StagedInstance } from './staging.mjs';

export interface DockerEvidence {
  uid: number; gid: number; rootReadOnly: boolean; effectiveCaps: string; noNewPrivileges: boolean;
  osReadable: boolean; scratchWriteErrno: string;
  networkDevices: string[]; node: string; hostname: string; candidateSha: string; bundleSha256: string;
  imageId: string; containerId: string; network: string; mounts: number; pidsLimit: number; memoryBytes: number; cpuLimit: number;
}
export interface DockerStageOptions {
  imageId: string;
  context?: string;
  onEvidence?: (evidence: DockerEvidence) => void | Promise<void>;
}
export interface DockerInstance extends StagedInstance {
  invoke(test: BusinessCase): Promise<JsonValue>;
  evidence(): DockerEvidence;
}
export declare function createDockerStage(options: DockerStageOptions):
  (invoke: RunCase, smokeCases: BusinessCase[], artifact: ReleaseArtifact) => Promise<DockerInstance>;
export declare function openDockerArtifact(options: DockerStageOptions, artifact: ReleaseArtifact,
  smokeCases: BusinessCase[]): Promise<DockerInstance>;
