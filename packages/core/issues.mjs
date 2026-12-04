export class LocalIssues {
  async create(incident) { return { provider: 'local', number: incident.id, title: 'P1 production outage',
    fingerprint: incident.fingerprint, deployedSha: incident.sha, updates: [] }; }
  async update(issue, event) { return { ...issue, updates: [...issue.updates, event] }; }
}

export class GitHubIssues {
  constructor({ repository, token, fetchImpl = fetch }) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !token) throw new Error('Set an explicit GitHub repository and token');
    this.base = 'https://api.github.com/repos/' + repository;
    this.headers = { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' };
    this.fetch = fetchImpl;
  }
  async request(route, method, body) {
    const response = await this.fetch(this.base + route, { method, headers: this.headers, body: JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error('GitHub Issues HTTP ' + response.status);
    return response.json();
  }
  async create(i) {
    const issue = await this.request('/issues', 'POST', { title: '[P1 production outage] ' + i.id,
      labels: ['bug', 'priority: critical'], body: ['Incident ' + i.id, 'Fingerprint ' + i.fingerprint, 'Deployed commit ' + i.sha].join('\n\n') });
    return { provider: 'github', number: issue.number, url: issue.html_url };
  }
  async update(issue, event) {
    // Source excerpts and validator diagnostics stay in the local audit.
    await this.request('/issues/' + issue.number + '/comments', 'POST', { body: 'Recovery status changed to ' + event.state + '.' });
    if (event.state === 'Recovered') await this.request('/issues/' + issue.number, 'PATCH', { state: 'closed' });
    return issue;
  }
}
