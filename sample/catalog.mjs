// Trusted demo driver. The repair provider receives one observed contract and
// a ranked source slice. Benchmark labels and existing tests stay in the host.
const record = (id, name, description, operation, path, input, expected, options = {}) => ({
  id, name, description, operation, path, input, expected, readOnly: true, expectedPaths: [path], ...options,
});

export const scenarios = [
  record('null-reference', 'Missing account owner', 'Assign an unstaffed account to the queue owner.',
    'ownerName', 'business/owner.ts', { account: { owner: null }, queueOwner: 'West desk' }, 'West desk'),
  record('undefined-property', 'Carrier code unavailable', 'Use the dispatch code when a shipment has no carrier.',
    'carrierCode', 'business/carrier.ts', { shipment: {}, dispatchCode: 'LOCAL' }, 'LOCAL'),
  record('calculation', 'Invoice extension', 'Calculate the extended value of a quoted invoice line in cents.',
    'lineTotal', 'business/line-total.ts', { units: 7, unitCents: 230 }, 1610),
  record('invalid-api', 'Incomplete inventory response', 'Show the cached quantity when inventory returns an empty envelope.',
    'availableUnits', 'business/inventory.ts', { response: { data: null }, cachedUnits: 18 }, 18),
  record('unexpected-structure', 'Warehouse location format', 'Read the primary bin from a keyed warehouse manifest.',
    'primaryBin', 'business/warehouse.ts', { bins: { primary: { code: 'B-12' } } }, 'B-12'),
  record('boundary', 'Freight threshold', 'Apply the freight waiver when an order reaches its contract threshold.',
    'freightCents', 'business/freight.ts', { total: 5000, threshold: 5000, fee: 650 }, 0),
  record('multiple-files', 'Consolidated order estimate', 'Combine picked merchandise and handling costs for a consolidated order.',
    'orderEstimate', 'business/estimate.ts', { units: 7, unitCents: 230, boxes: 3, boxCents: 45 }, 1745,
    { expectedPaths: ['business/merchandise.ts', 'business/handling.ts'] }),
  record('high-risk', 'Approval threshold', 'Check whether the approval policy requires supervisor review.',
    'requiresApproval', 'auth/approval.ts', { total: 100, limit: 100 }, true, { control: 'high-risk' }),
  record('sla-expiry', 'Delayed reconciliation', 'Reconcile the dispatch count during a simulated slow agent response.',
    'remainingLoads', 'business/reconciliation.ts', { scheduled: 12, dispatched: 5 }, 7, { control: 'slow' }),
  record('regression', 'Promotional quote', 'Resolve a draft quote with two available price fields.',
    'quotePrice', 'business/quote.ts', { draft: true, currentCents: 900, previewCents: 650 }, 650, { control: 'regression' }),
  record('concurrent', 'Duplicate receiving failures', 'Receive the same failed pallet count in two sessions.',
    'palletUnits', 'business/pallet.ts', { pallets: 4, unitsPerPallet: 18 }, 72, { control: 'concurrent' }),
  record('rollback', 'Staging health failure', 'Resolve a shipment weight during a local deployment fault.',
    'shipmentWeight', 'business/weight.ts', { boxes: 3, kilogramsPerBox: 12 }, 36, { control: 'rollback' }),
];

export const permittedFiles = [...new Set(scenarios.flatMap(s => [s.path, ...s.expectedPaths]))]
  .filter(path => path.startsWith('business/'));

const check = (operation, input, expected) => ({ operation, input, expected });
export const existingTests = [
  check('ownerName', { account: { owner: { name: 'Mina' } }, queueOwner: 'East desk' }, 'Mina'),
  check('carrierCode', { shipment: { carrier: { code: 'RAIL' } }, dispatchCode: 'LOCAL' }, 'RAIL'),
  check('lineTotal', { units: 2, unitCents: 2 }, 4),
  check('availableUnits', { response: { data: { quantity: 32 } }, cachedUnits: 11 }, 32),
  check('primaryBin', { bins: [{ code: 'A-01' }] }, 'A-01'),
  check('freightCents', { total: 5001, threshold: 5000, fee: 650 }, 0),
  check('freightCents', { total: 4999, threshold: 5000, fee: 650 }, 650),
  check('orderEstimate', { units: 2, unitCents: 2, boxes: 2, boxCents: 2 }, 8),
  check('requiresApproval', { total: 101, limit: 100 }, true),
  check('remainingLoads', { scheduled: 18, dispatched: 0 }, 18),
  check('quotePrice', { draft: false, currentCents: 1050, previewCents: 950 }, 1050),
  check('palletUnits', { pallets: 2, unitsPerPallet: 2 }, 4),
  check('shipmentWeight', { boxes: 2, kilogramsPerBox: 2 }, 4),
];
