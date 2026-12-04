import { merchandiseCents } from './merchandise.js';
import { handlingCents } from './handling.js';

export function orderEstimate(row: any): any {
  return merchandiseCents(row) + handlingCents(row);
}
