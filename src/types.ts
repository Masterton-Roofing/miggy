export interface Env {
  DB: D1Database;
  JOBS: Queue<PushJob>;
  GITHUB_WEBHOOK_SECRET: string;
}

export interface GitHubPushPayload {
  ref?: string;
  after?: string;
  repository?: { full_name?: string };
  sender?: { login?: string };
  head_commit?: { message?: string } | null;
  commits?: Array<{ message?: string }>;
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
