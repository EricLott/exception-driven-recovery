export { loadSources, evaluate, executeCase, validateSources } from './language.mjs';
export { createLocalizer, lexicalEmbedding } from './localize.mjs';
import { offlineProposal } from './synthesize.mjs';
import { ollamaProposal } from './ollama.mjs';

export async function proposeRepair(context, { provider = 'offline', model } = {}) {
  if (provider === 'offline') return offlineProposal(context);
  if (provider === 'ollama') return ollamaProposal(context, model);
  if (provider && typeof provider.propose === 'function') return provider.propose(context);
  throw new Error('Unknown repair provider');
}
