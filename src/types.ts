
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
  eventType: "push";
  payload: GitHubPushPayload;
}

export interface GitHubCommit {
  sha: string;
  commit: {
    tree: {
      sha: string;
    };
  };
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
