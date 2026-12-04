import type { BusinessCase, RepairProposal } from '../repair/index.mjs';
import type { ApproveCandidate, LocalizationEvidence, PatchSize, ValidateCandidate, ValidationCheck } from './policy.mjs';
import type { ReleaseArtifact, RunCase, StageInstance } from './staging.mjs';

export interface RuntimeOptions {
  directory: string;
  sampleRoot?: string;
  existingTests?: BusinessCase[];
  permittedFiles?: string[];
  validateCandidate?: ValidateCandidate;
  approveCandidate?: ApproveCandidate;
  stageInstance?: StageInstance;
}

/** Pass the original handle back to this runtime. Handles have object identity. */
export interface Worktree {
  readonly path: string;
  readonly sha: string;
}

export interface ValidationReport {
  confidence: number;
  checks: ValidationCheck[];
  diff: string;
  patchSize: PatchSize;
  reason: string;
}

export interface AcceptedCandidate extends ValidationReport {
  ok: true;
  decision: 'Deploy';
  risk: 'low';
  candidateSha: string;
}

export interface RejectedCandidate extends ValidationReport {
  ok: false;
  decision: 'Escalated' | 'Failed';
  risk: 'high' | 'elevated';
}

export interface DeploymentResult {
  ok: boolean;
  activeSha: string;
  previousSha?: string;
  staged?: boolean;
  rolledBack: boolean;
  rollbackVerified?: boolean;
  recoveryPending?: boolean;
  cleanupWarning?: string;
  reason: string;
}

export interface RecoveryRuntime {
  readonly baselineSha: string;
  activeSha(): string;
  activeArtifact(): ReleaseArtifact;
  /** For an external deployment target, verify its serving revision and the
   * original read-only business contract before reconciling an interrupted job. */
  confirmDeployment?(request: {
    candidateSha: string;
    previousSha: string;
    scenario: BusinessCase;
  }): Promise<boolean>;
  /** False when the release requires rollback recovery or the runtime is closed. */
  recoveryReady(): boolean;
  /** Wait for active operations and release exclusive ownership of the data directory. */
  close(): Promise<void>;
  invoke: RunCase;
  begin(sha?: string): Promise<Worktree>;
  release(attempt: Worktree): Promise<void>;
  validate(attempt: Worktree, scenario: BusinessCase & { path?: string },
    proposal: Pick<RepairProposal, 'edits' | 'regression'>, diagnostic: LocalizationEvidence
  ): Promise<AcceptedCandidate | RejectedCandidate>;
  /** The runtime checks the identity of the accepted candidate and worktree. */
  deploy(attempt: Worktree, scenario: BusinessCase, validation: AcceptedCandidate,
    options?: { failHealth?: boolean }): Promise<DeploymentResult>;
}

export declare function createRuntime(options: RuntimeOptions): Promise<RecoveryRuntime>;
