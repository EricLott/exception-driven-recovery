// Evaluator-only examples. The agent never receives this file or these values.
export const holdouts = {
  ownerName: [[{ account: { owner: null }, queueOwner: 'South desk' }, 'South desk'], [{ account: { owner: { name: 'Jo' } }, queueOwner: 'Q' }, 'Jo']],
  carrierCode: [[{ shipment: {}, dispatchCode: 'AIR' }, 'AIR'], [{ shipment: { carrier: { code: 'EXP' } }, dispatchCode: 'AIR' }, 'EXP']],
  lineTotal: [[{ units: 0, unitCents: 319 }, 0], [{ units: 3, unitCents: 119 }, 357]],
  availableUnits: [[{ response: { data: null }, cachedUnits: 0 }, 0], [{ response: { data: { quantity: 0 } }, cachedUnits: 7 }, 0]],
  primaryBin: [[{ bins: { primary: { code: 'C-26' } } }, 'C-26'], [{ bins: [{ code: 'H-3' }] }, 'H-3']],
  freightCents: [[{ total: 10, threshold: 10, fee: 5 }, 0], [{ total: 9, threshold: 10, fee: 5 }, 5]],
  orderEstimate: [[{ units: 0, unitCents: 800, boxes: 3, boxCents: 40 }, 120], [{ units: 4, unitCents: 115, boxes: 1, boxCents: 17 }, 477]],
  requiresApproval: [[{ total: 9, limit: 10 }, false], [{ total: 10, limit: 10 }, true]],
  remainingLoads: [[{ scheduled: 0, dispatched: 0 }, 0], [{ scheduled: 20, dispatched: 11 }, 9]],
  quotePrice: [[{ draft: true, currentCents: 78, previewCents: 45 }, 45], [{ draft: false, currentCents: 78, previewCents: 45 }, 78]],
  palletUnits: [[{ pallets: 1, unitsPerPallet: 32 }, 32], [{ pallets: 0, unitsPerPallet: 20 }, 0]],
  shipmentWeight: [[{ boxes: 3, kilogramsPerBox: 5 }, 15], [{ boxes: 0, kilogramsPerBox: 5 }, 0]]
};

export async function evaluateHoldouts(runtime, operation) {
  return Promise.all(holdouts[operation].map(async ([input, expected]) => {
    try { await runtime.invoke({ operation, input, expected }); return true; }
    catch { return false; }
  }));
}
