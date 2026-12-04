
export interface Env {
  DB: D1Database;
  JOBS: Queue<PushJob>;
  GITHUB_WEBHOOK_SECRET: string;
  GITHUB_TOKEN: string;
}

export interface GitHubPushPayload {
  ref?: string;
  before?: string;
  after?: string;
  repository?: {
    full_name?: string;
  };
  sender?: {
    login?: string;
  };
  head_commit?: {
    message?: string;
  } | null;
  commits?: Array<{
    message?: string;
  }>;
}

export interface PushJob {
  id: string;
  deliveryId: string;
  repository: string;
  branch: string;
  commitSha: string;
  sender: string;
  isBotCommit: boolean;
  language: string;
  project: string;
  eventType: "push";
  payload: GitHubPushPayload;
}

export interface MiggyProjectConfig {
  project: string;
  language: string;
  branch: string;
  enabled: boolean;
}

export interface GitHubCommit {
  sha: string;
  commit: {
    tree: {
      sha: string;
    };
    author?: {
      name?: string;
      email?: string;
      date?: string;
    } | null;
    message?: string;
  };
  author?: {
    login?: string;
  } | null;
}

export interface GitHubTreeEntry {
  path: string;
  mode: string;
  type: "blob" | "tree" | "commit";
  sha: string;
  size?: number;
}

export interface GitHubTree {
  sha: string;
  truncated: boolean;
  tree: GitHubTreeEntry[];
}

export interface GitHubBlob {
  sha: string;
  size: number;
  encoding: string;
  content: string;
}

export interface InspectionIssue {
  severity: "error" | "warning" | "info";
  check: string;
  file?: string;
  line?: number;
  message: string;
  suggestion?: string;
}

export interface CheckResult {
  name: string;
  status: "passed" | "warning" | "failed" | "unavailable";
  summary: string;
}
