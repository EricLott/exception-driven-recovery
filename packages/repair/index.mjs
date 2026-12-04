export { loadSources, evaluate, executeCase, validateSources } from './language.mjs';
export { createLocalizer, lexicalEmbedding } from './localize.mjs';
import { offlineProposal } from './synthesize.mjs';
import { ollamaProposal } from './ollama.mjs';
import { reviewedProposal } from './reviewed.mjs';

export async function proposeRepair(context, { provider = 'offline', model, modelPort } = {}) {
  if (provider === 'offline') return offlineProposal(context);
  if (provider === 'ollama') return ollamaProposal(context, model, false, modelPort);
  if (provider === 'ollama-keyed') return ollamaProposal(context, model, true, modelPort);
  if (provider === 'hybrid-reviewed') return reviewedProposal(context, model, modelPort);
  if (provider === 'hybrid') {
    const candidate = offlineProposal(context);
    if (candidate.edits.length) return { ...candidate, provider, repairSource: 'offline', modelAttempts: 0 };
    const modeled = await ollamaProposal(context, model, false, modelPort);
    return { ...modeled, provider, repairSource: 'ollama', attempts: candidate.attempts,
      evidence: ['The bounded source search found no matching edit.', ...modeled.evidence] };
  }
  if (provider === 'hybrid-model-first') {
    const modeled = await ollamaProposal(context, model, false, modelPort);
    if (modeled.edits.length) return { ...modeled, provider };
    const searched = offlineProposal(context);
    return { ...searched, provider, model: modeled.model, modelProtocol: modeled.modelProtocol, usage: modeled.usage,
      modelAttempts: modeled.modelAttempts, replayAttempts: modeled.replayAttempts,
      fallbackReason: modeled.rootCause,
      evidence: ['The local model supplied no matching edit. The bounded source search ran next.', ...searched.evidence] };
  }
  if (provider && typeof provider.propose === 'function') return provider.propose(context);
  throw new Error('Unknown repair provider');
}
