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
  /** Optional business intent from trusted application configuration. */
  contractIntent?: string;
}

export interface DiagnosticContext {
  sha: string;
  mode: DiagnosticMode;
  incident: BusinessCase & { stack: string };
  ranked: RankedSymbol[];
  memory: PriorRepair[];
  embedding: string | null;
  contractIntent?: string;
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
  /** Which strategy produced the final proposal, including for the hybrid provider. */
  repairSource?: 'offline' | 'ollama';
  modelAttempts?: number;
  /** Reason a model-first run continued with the bounded source search. */
  fallbackReason?: string;
  replayAttempts?: { round: number; status: 'matched' | 'rejected'; reason?: string }[];
  edits: SourceEdit[];
  regression: BusinessCase;
  rootCause: string;
  evidence: string[];
  /** A model can omit a self-estimate. The deployment policy scores independent evidence. */
  confidence: number | null;
  captureId?: string;
  regressionSource?: 'captured-contract' | 'model-assertion';
  modelProtocol?: 'assertion-v1' | 'capture-v2-qualified' | 'candidate-review-v2';
  decisionSource?: 'ollama' | null;
  selection?: {
    status: 'selected' | 'reviewed-single' | 'abstained' | 'unavailable' | 'no-candidates';
    candidates: { id: string; digest: string }[];
    selected: string | null;
    reason?: string;
  };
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
export declare function evaluate(sources: SourceMap, operation: string, input: JsonValue, partial?: boolean): JsonValue | undefined;
export declare function executeCase(sources: SourceMap, observation: BusinessCase, partial?: boolean): JsonValue;
export declare function createLocalizer(options?: { embedding?: EmbeddingProvider }): FaultLocalizer;
export declare function proposeRepair(context: DiagnosticContext, options?: {
  provider?: 'offline' | 'ollama' | 'ollama-keyed' | 'hybrid' | 'hybrid-model-first' | 'hybrid-reviewed' | RepairProvider;
  model?: string;
  /** Trusted host setting. Inference always uses the literal IPv4 loopback host. */
  modelPort?: number;
}): Promise<RepairProposal>;
