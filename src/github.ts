
import type {
  Env,
  GitHubBlob,
  GitHubCommit,
  GitHubTree,
  GitHubTreeEntry,
} from "./types";

const API = "https://api.github.com";
const REPORT_PATH = ".miggy/MIGGY-OUT.html";
const LEGACY_REPORT_PATH = "MIGGY-OUT.html";
const MAX_ATTEMPTS = 4;

export class GitHubApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "GitHubApiError";
  }

  get transient(): boolean {
    return this.status === 429 || this.status >= 500;
  }
}

export class GitReferenceConflictError extends Error {
  constructor() {
    super("GitHub rejected the branch update because the branch changed");
    this.name = "GitReferenceConflictError";
  }
}

interface GitHubGraphQLBlobResponse {
  data?: {
    repository?: Record<string, { text: string | null } | null> | null;
  };
  errors?: Array<{ message: string }>;
}

export class GitHubClient {
  constructor(
    private readonly env: Env,
    private readonly repository: string,
    private readonly branch = "master",
  ) {}

  private encodeRepository(): string {
    return this.repository.split("/").map(encodeURIComponent).join("/");
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
    let lastError: Error | undefined;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const response = await fetch(`${API}${path}`, {
        ...init,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${this.env.GITHUB_TOKEN}`,
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "MiggyBot",
          ...(init.body ? { "Content-Type": "application/json" } : {}),
          ...init.headers,
        },
      });

      if (response.ok) {
        if (response.status === 204) return undefined as T;
        return response.json() as Promise<T>;
      }

      const status = response.status;
      const errorMessage = status === 401
        ? "Authentication failed"
        : status === 403
          ? "Request forbidden or API rate limit reached"
          : status === 404
            ? "Requested GitHub resource was not found"
            : status === 409
              ? "Reference conflict"
              : "GitHub API request failed";
      const error = new GitHubApiError(status, `GitHub API ${status}: ${errorMessage}`);

      if (status === 409 || status === 422) {
        throw status === 409
          ? new GitReferenceConflictError()
          : error;
      }

      lastError = error;
      if (!error.transient || attempt === MAX_ATTEMPTS) throw error;

      const retryAfter = Number(response.headers.get("retry-after") ?? "0");
      const delay = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, 30_000)
        : Math.min(250 * 2 ** (attempt - 1), 5_000);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }

    throw lastError ?? new GitHubApiError(0, "GitHub API request failed");
  }

  async getCommit(sha: string): Promise<GitHubCommit> {
    if (!/^[a-f0-9]{40}$/i.test(sha)) {
      throw new Error("Invalid commit SHA");
    }
    return this.request(
      `/repos/${this.encodeRepository()}/commits/${sha}`,
    );
  }

  async getTree(sha: string): Promise<GitHubTree> {
    if (!/^[a-f0-9]{40}$/i.test(sha)) {
      throw new Error("Invalid tree SHA");
    }
    return this.request(
      `/repos/${this.encodeRepository()}/git/trees/${sha}?recursive=1`,
    );
  }

  async getBlob(sha: string): Promise<string> {
    if (!/^[a-f0-9]{40}$/i.test(sha)) {
      throw new Error("Invalid blob SHA");
    }
    const blob = await this.request<GitHubBlob>(
      `/repos/${this.encodeRepository()}/git/blobs/${sha}`,
    );

    if (blob.encoding !== "base64") {
      throw new Error(`Unexpected blob encoding: ${blob.encoding}`);
    }

    const binary = atob(blob.content.replace(/\s/g, ""));
    const bytes = Uint8Array.from(
      binary,
      (character) => character.charCodeAt(0),
    );

    return new TextDecoder().decode(bytes);
  }

  async getBlobBatch(
    commitSha: string,
    files: GitHubTreeEntry[],
  ): Promise<Map<string, string>> {
    if (!/^[a-f0-9]{40}$/i.test(commitSha)) {
      throw new Error("Invalid commit SHA");
    }
    if (files.length === 0) return new Map();

    const [owner, name] = this.repository.split("/");
    if (!owner || !name) {
      throw new Error("Invalid repository name");
    }
    const variables: Record<string, string> = { owner, name };
    const definitions = ["$owner: String!", "$name: String!"];
    const fields = files.map((file, index) => {
      const variable = `expression${index}`;
      definitions.push(`$${variable}: String!`);
      variables[variable] = `${commitSha}:${file.path}`;
      return `blob${index}: object(expression: $${variable}) { ... on Blob { text } }`;
    });
    const query =
      `query(${definitions.join(", ")}) { ` +
      `repository(owner: $owner, name: $name) { ${fields.join(" ")} } }`;

    const result = await this.request<GitHubGraphQLBlobResponse>(
      "/graphql",
      {
        method: "POST",
        body: JSON.stringify({ query, variables }),
      },
    );

    if (result.errors?.length) {
      throw new Error(
        `GitHub GraphQL API: ${result.errors[0].message.slice(0, 500)}`,
      );
    }

    const repository = result.data?.repository;
    if (!repository) {
      throw new Error("GitHub GraphQL API returned no repository data");
    }

    const contents = new Map<string, string>();
    files.forEach((file, index) => {
      const content = repository[`blob${index}`]?.text;
      if (typeof content === "string") contents.set(file.path, content);
    });
    return contents;
  }

  async publishReport(
    report: string,
    inspectedSha: string,
  ): Promise<{ commitSha: string | null; duplicate: boolean }> {
    for (let attempt = 1; attempt <= 3; attempt++) {
      // Always base the report commit on the latest master SHA.
      const latest = await this.request<{ object: { sha: string } }>(
        `/repos/${this.encodeRepository()}/git/ref/heads/${encodeURIComponent(this.branch)}`,
      );
      const latestSha = latest.object.sha;
      const latestCommit = await this.getCommit(latestSha);
      const latestTree = await this.getTree(latestCommit.commit.tree.sha);
      const existingReport = latestTree.tree.find(
        (entry) => entry.path === REPORT_PATH && entry.type === "blob",
      );
      const legacyReport = latestTree.tree.find(
        (entry) => entry.path === LEGACY_REPORT_PATH && entry.type === "blob",
      );

      if (existingReport) {
        const existingContent = await this.getBlob(existingReport.sha);
        if (existingContent === report && !legacyReport) {
          return { commitSha: latestSha, duplicate: true };
        }
      }

      const blob = await this.request<{ sha: string }>(
        `/repos/${this.encodeRepository()}/git/blobs`,
        {
          method: "POST",
          body: JSON.stringify({
            content: report,
            encoding: "utf-8",
          }),
        },
      );

      const treeEntries: Array<{
        path: string;
        mode: string;
        type: "blob";
        sha: string | null;
      }> = [{
        path: REPORT_PATH,
        mode: "100644",
        type: "blob",
        sha: blob.sha,
      }];
      if (legacyReport) {
        treeEntries.push({
          path: LEGACY_REPORT_PATH,
          mode: "100644",
          type: "blob",
          sha: null,
        });
      }

      const tree = await this.request<{ sha: string }>(
        `/repos/${this.encodeRepository()}/git/trees`,
        {
          method: "POST",
          body: JSON.stringify({
            base_tree: latestCommit.commit.tree.sha,
            tree: treeEntries,
          }),
        },
      );

      const commit = await this.request<{ sha: string }>(
        `/repos/${this.encodeRepository()}/git/commits`,
        {
          method: "POST",
          body: JSON.stringify({
            message:
              `Update ${REPORT_PATH} for ${inspectedSha}\n\n` +
              "Automated-By: Masterton Worker",
            tree: tree.sha,
            parents: [latestSha],
          }),
        },
      );

      try {
        await this.request(
          `/repos/${this.encodeRepository()}/git/refs/heads/${encodeURIComponent(this.branch)}`,
          {
            method: "PATCH",
            body: JSON.stringify({
              sha: commit.sha,
              force: false,
            }),
          },
        );
        return { commitSha: commit.sha, duplicate: false };
      } catch (error) {
        if (
          error instanceof GitReferenceConflictError ||
          (error instanceof GitHubApiError && (error.status === 409 || error.status === 422))
        ) {
          if (attempt === 3) {
            throw new GitReferenceConflictError();
          }
          continue;
        }
        throw error;
      }
    }

    throw new GitReferenceConflictError();
  }

  async getBranch(): Promise<{ commit: { sha: string } }> {
    return this.request(
      `/repos/${this.encodeRepository()}/branches/${encodeURIComponent(this.branch)}`,
    );
  }
}
