import type { BusinessCase, RankedSymbol, RepairProposal, SourceMap } from '../repair/index.mjs';
import type { RunCase } from './staging.mjs';

export interface PatchSize {
  files: number;
  added: number;
  removed: number;
  lines: number;
}

export interface ValidationCheck {
  name: string;
  passed: boolean;
  detail: string;
  ms: number;
}

export interface LocalizationEvidence {
  ranked?: (Pick<RankedSymbol, 'path'> & Partial<Pick<RankedSymbol, 'stack' | 'dependency' | 'similarity'>>)[];
}

export interface EvidenceAssessment {
  confidence: number;
  localized: boolean;
  limited: boolean;
}

export interface CandidateValidation {
  /** Base revision of the isolated worktree. */
  sha: string;
  runCase: RunCase;
}

export interface CandidatePolicy {
  /** Base revision of the isolated worktree. */
  sha: string;
  files: string[];
  patchSize: PatchSize;
  confidence: number;
}

/** Synchronous, additive vetoes. Only true permits validation to continue. */
export type ValidateCandidate = (candidate: CandidateValidation) => boolean;
export type ApproveCandidate = (candidate: CandidatePolicy) => boolean;

export declare function protectedFile(name: string): boolean;
export declare function screenProposal(proposal: Pick<RepairProposal, 'edits' | 'regression'>,
  scenario: BusinessCase & { path?: string }, sources: SourceMap, permitted: ReadonlySet<string>): void;
export declare function assessEvidence(checks: Pick<ValidationCheck, 'name' | 'passed'>[],
  diagnostic: LocalizationEvidence, changes: string[], patchSize: Pick<PatchSize, 'lines'>): EvidenceAssessment;
