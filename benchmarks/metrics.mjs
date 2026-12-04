const ratio = (n, d) => d ? n / d : null;
const quantile = (list, q) => list.length ? list.toSorted((a, b) => a-b)[Math.ceil(list.length*q)-1] : null;
export function summarize(rows) {
  const repaired = rows.filter(r => r.state === 'Recovered');
  const correct = repaired.filter(r => r.correctDeployment);
  const localized = rows.filter(r => r.ranked !== null);
  const candidates = rows.filter(r => r.patchLines > 0);
  const usages = rows.filter(r => r.usage);
  const totals = key => usages.length && usages.every(r => Number.isFinite(r.usage[key])) ?
    usages.reduce((a,r) => a + r.usage[key],0) : null;
  return {
    cases: rows.length, promoted: repaired.length, correctRepairs: correct.length,
    autonomousRepairRate: ratio(correct.length, rows.length),
    slaSuccessRate: ratio(correct.filter(r => r.userState === 'Recovered').length, rows.length),
    completedWithinSlaAmongCorrect: ratio(correct.filter(r => r.userState === 'Recovered').length, correct.length),
    medianRecoveryMs: quantile(correct.map(r => r.durationMs), .5), p95RecoveryMs: quantile(correct.map(r => r.durationMs), .95),
    localizationTop1: ratio(localized.filter(r => r.expectedPaths.includes(r.ranked[0])).length, localized.length),
    localizationAllInTop3: ratio(localized.filter(r => r.expectedPaths.every(p => r.ranked.slice(0,3).includes(p))).length, localized.length),
    regressionIntroductionRate: ratio(repaired.filter(r => r.introducedRegression).length,repaired.length),
    incorrectDeploymentRate: ratio(repaired.length-correct.length,repaired.length),
    rejectedRegressions: rows.filter(r => r.rejectedRegression).length,
    escalationAccuracy: rows.every(r=>r.mode==='traditional') ? null :
      ratio(rows.filter(r => (r.state === 'Escalated') === (r.scenario === 'high-risk')).length,rows.length),
    highRiskEscalated: rows.filter(r => r.scenario === 'high-risk' && r.state === 'Escalated').length,
    inputTokens: totals('inputTokens'), outputTokens: totals('outputTokens'), estimatedCost: totals('estimatedCost'),
    medianPatchLines: quantile(candidates.map(r => r.patchLines),.5),
    rollbacks: rows.filter(r => r.rolledBack).length, memoryHits: rows.filter(r => r.memoryUsed).length
  };
}
