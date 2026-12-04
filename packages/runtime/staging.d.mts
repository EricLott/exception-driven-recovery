import type { BusinessCase, JsonValue } from '../repair/index.mjs';

/** Invokes the compiled business rule and asserts its expected result synchronously. */
export type RunCase = (fixture: BusinessCase) => JsonValue;

export interface StagedInstance {
  health(): Promise<boolean>;
  /** Injects a post-promotion health failure in the local rollback scenario. */
  fail(): void;
  close(): Promise<void>;
}

export type StageInstance = (invoke: RunCase, smokeCases: BusinessCase[]) => Promise<StagedInstance>;
export declare const stage: StageInstance;
