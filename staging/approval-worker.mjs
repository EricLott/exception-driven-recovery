import { generateKeyPairSync } from 'node:crypto';
import { signApproval } from './release-control.mjs';

// Used only by the disposable drill. A production operator replaces this with
// a real approval policy and an independently protected signing identity.
const [tenant, target, operator] = process.argv.slice(2);
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
process.send({ publicKey: publicKey.export({ format: 'pem', type: 'spki' }), pid: process.pid });
process.on('message', ({ id, approval }) => {
  if (approval?.tenant !== tenant || approval.target !== target || approval.operator !== operator ||
      approval.expiresAt < Date.now() || approval.expiresAt > Date.now() + 60000) {
    process.send({ id, error: 'Approval is outside the configured staging scope.' });
    return;
  }
  process.send({ id, signed: signApproval(approval, privateKey) });
});
