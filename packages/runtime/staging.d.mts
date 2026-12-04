import type { BusinessCase, JsonValue } from '../repair/index.mjs';

/** Invokes the compiled business rule and asserts its expected result synchronously. */
export type RunCase = (fixture: BusinessCase) => JsonValue;

export interface ReleaseArtifact {
  readonly candidateSha: string;
  readonly baseSha: string | null;
  readonly bundleSha256: string;
  readonly sources: Readonly<Record<string, string>>;
  readonly modules: Readonly<Record<string, string>>;
}

export interface StagedInstance {
  health(): Promise<boolean>;
  /** Injects a post-promotion health failure in the local rollback scenario. */
  fail(): void;
  close(): Promise<void>;
}

export type StageInstance = (invoke: RunCase, smokeCases: BusinessCase[], artifact: ReleaseArtifact) => Promise<StagedInstance>;
export declare function stage(invoke: RunCase, smokeCases: BusinessCase[], artifact?: ReleaseArtifact): Promise<StagedInstance>;
