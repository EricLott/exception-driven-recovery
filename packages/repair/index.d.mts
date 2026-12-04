/** Serializable values carried by a captured business contract. */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type SourceMap = Record<string, string>;
export type DiagnosticMode = 'stack' | 'semantic' | 'dependency' | 'memory';

export interface BusinessCase {
  operation: string;
  input: JsonValue;
  expected: JsonValue;
}

export interface EmbeddingProvider {
  name: string;
  embed(text: string): ArrayLike<number> | Promise<ArrayLike<number>>;
}

export interface RankedSymbol {
  path: string;
  symbol: string;
  kind: 'class' | 'method' | 'function';
  editable: boolean;
  startLine: number;
  endLine: number;
  stack: boolean;
  dependency: boolean;
  similarity: number;
  score: number;
  source: string;
}

export interface SourceEdit {
  path: string;
  content: string;
  before?: string;
}

export interface PriorRepair {
  incidentId: string;
  sha: string;
  rootCause: string;
  edits: (SourceEdit & { before: string })[];
}

export interface DiagnosticRequest {
  sources: SourceMap;
  sha: string;
  incident: BusinessCase & { stack?: string; name?: string; message?: string };
  mode?: DiagnosticMode;
  memory?: (PriorRepair & { operation: string })[];
}

export interface DiagnosticContext {
  sha: string;
  mode: DiagnosticMode;
  incident: BusinessCase & { stack: string };
  ranked: RankedSymbol[];
  memory: PriorRepair[];
  embedding: string | null;
}

export interface FaultLocalizer {
  diagnose(request: DiagnosticRequest): Promise<DiagnosticContext>;
}

export interface ModelUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  estimatedCost: number | null;
}

export interface RepairProposal {
  provider: string;
  model?: string;
  edits: SourceEdit[];
  regression: BusinessCase;
  rootCause: string;
  evidence: string[];
  confidence: number;
  risk: 'low' | 'moderate' | 'high' | 'unknown';
  usage: ModelUsage;
  attempts?: number;
  memoriesProvided?: number;
  /** Null when causal reliance on supplied history is unknown. */
  memoryHit?: boolean | null;
  memoryMatchIncidentId?: string | null;
}

export interface RepairProvider {
  propose(context: DiagnosticContext): RepairProposal | Promise<RepairProposal>;
}

export declare const lexicalEmbedding: { name: string; embed(text: string): Float64Array };
export declare function loadSources(directory: string): Promise<SourceMap>;
export declare function validateSources(sources: SourceMap): true;
export declare function evaluate(sources: SourceMap, operation: string, input: JsonValue): JsonValue | undefined;
export declare function executeCase(sources: SourceMap, observation: BusinessCase, partial?: boolean): JsonValue;
export declare function createLocalizer(options?: { embedding?: EmbeddingProvider }): FaultLocalizer;
export declare function proposeRepair(context: DiagnosticContext, options?: {
  provider?: 'offline' | 'ollama' | RepairProvider;
  model?: string;
}): Promise<RepairProposal>;
