const states = ['Detected', 'Diagnosing', 'Remediating', 'Validating', 'Deploying', 'Recovered', 'Escalated', 'Failed'];
const revision = /^[a-f0-9]{40}$/;

export function incidentSummary(incident) {
  const { id, scenarioId, sha, state, userState, createdAt, deadline, finishedAt, occurrences, phases, fingerprint } = incident;
  const deployment = incident.result?.deployment;
  return { id, scenarioId, sha, state, userState, createdAt, deadline, finishedAt, occurrences, phases, fingerprint,
    timeline: incident.timeline.slice(-16).map(({ state, at }) => ({ state, at })),
    result: !deployment ? {} : { deployment: { ok: deployment.ok, rolledBack: deployment.rolledBack,
      previousSha: deployment.previousSha, activeSha: deployment.activeSha } } };
}

export function verifyReplay(service, scenario, ticket) {
  if (scenario?.readOnly !== true || !ticket || typeof ticket !== 'object' ||
      typeof ticket.incidentId !== 'string' || ticket.incidentId.length > 80 ||
      !revision.test(ticket.sourceSha) || !revision.test(ticket.targetSha)) return false;
  const incident = service.store.get(ticket.incidentId);
  const deployment = incident?.result?.deployment;
  return incident?.scenarioId === scenario.id && incident.sha === ticket.sourceSha &&
    incident.state === 'Recovered' && incident.userState === 'Recovered' &&
    Number.isFinite(incident.finishedAt) && incident.finishedAt <= incident.deadline &&
    deployment?.ok === true && deployment.rolledBack === false &&
    deployment.previousSha === ticket.sourceSha && deployment.activeSha === ticket.targetSha &&
    ticket.targetSha !== ticket.sourceSha && service.runtime.recoveryReady() && service.runtime.activeSha() === ticket.targetSha;
}

export function formatMetrics(workers, metrics, subscribers, responses) {
  const lines = [];
  function measure(name, type, description, samples) {
    lines.push('# HELP ' + name + ' ' + description, '# TYPE ' + name + ' ' + type, ...samples);
  }
  measure('edr_worker_capacity', 'gauge', 'Configured parallel local repair slots.', ['edr_worker_capacity ' + workers.limit]);
  measure('edr_workers_running', 'gauge', 'Repairs currently executing.', ['edr_workers_running ' + workers.running]);
  measure('edr_incidents_queued', 'gauge', 'Incidents waiting for a repair slot.', ['edr_incidents_queued ' + workers.queued]);
  measure('edr_sse_subscribers', 'gauge', 'Connected status streams.', ['edr_sse_subscribers ' + subscribers]);
  measure('edr_incidents', 'gauge', 'Stored incidents by current lifecycle state.',
    states.map(state => 'edr_incidents{state="' + state + '"} ' + (metrics.states[state] ?? 0)));
  measure('edr_expired_sessions', 'gauge', 'Stored incidents with an expired session outcome.', ['edr_expired_sessions ' + metrics.expiredSessions]);
  measure('edr_recovery_duration_seconds', 'summary', 'Elapsed time for stored successful repairs.',
    ['edr_recovery_duration_seconds_sum ' + metrics.recoveryDurationMsSum / 1000, 'edr_recovery_duration_seconds_count ' + metrics.recovered]);
  measure('edr_http_responses_total', 'counter', 'Completed responses since host start by status class.',
    [2, 3, 4, 5].map(group => 'edr_http_responses_total{status_class="' + group + 'xx"} ' + responses[group]));
  return lines.join('\n') + '\n';
}
