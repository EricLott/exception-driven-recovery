export interface IssueIncident {
  id: string;
  fingerprint: string;
  sha: string;
}

export interface IncidentEvent {
  at: number;
  state: 'Detected' | 'Diagnosing' | 'Remediating' | 'Validating' | 'Deploying' | 'Recovered'
    | 'Escalated' | 'Failed' | 'SLA Expired';
  message: string;
}

export interface IssueReference {
  provider: string;
  number: string | number;
  url?: string;
}

export interface IssueProvider<T extends IssueReference = IssueReference> {
  create(incident: IssueIncident): Promise<T>;
  update(issue: T, event: IncidentEvent): Promise<T>;
}

export interface LocalIssue extends IssueReference {
  provider: 'local';
  number: string;
  title: string;
  updates: IncidentEvent[];
}

export declare class LocalIssues implements IssueProvider<LocalIssue> {
  create(incident: IssueIncident): Promise<LocalIssue>;
  update(issue: LocalIssue, event: IncidentEvent): Promise<LocalIssue>;
}

export interface GitHubIssue extends IssueReference {
  provider: 'github';
  number: number;
  url: string;
}

export declare class GitHubIssues implements IssueProvider<GitHubIssue> {
  constructor(options: { repository: string; token: string; fetchImpl?: typeof fetch });
  create(incident: IssueIncident): Promise<GitHubIssue>;
  update(issue: GitHubIssue, event: IncidentEvent): Promise<GitHubIssue>;
  request(route: string, method: string, body: unknown): Promise<unknown>;
}
