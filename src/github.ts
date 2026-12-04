
import type {
  Env,
  GitHubBlob,
  GitHubCommit,
  GitHubTree,
} from "./types";

const API = "https://api.github.com";
const REPOSITORY = "Masterton-Roofing/frontend";
const BRANCH = "main";

export class GitHubClient {
  constructor(private readonly env: Env) {}

  private async request<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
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

    if (!response.ok) {
      const detail = await response.text();
      throw new Error(
        `GitHub API ${response.status}: ${detail.slice(0, 1000)}`,
      );
    }

    return response.json() as Promise<T>;
  }

  async getCommit(sha: string): Promise<GitHubCommit> {
    return this.request(
      `/repos/${REPOSITORY}/commits/${sha}`,
    );
  }

  async getTree(sha: string): Promise<GitHubTree> {
    return this.request(
      `/repos/${REPOSITORY}/git/trees/${sha}?recursive=1`,
    );
  }

  async getBlob(sha: string): Promise<string> {
    const blob = await this.request<GitHubBlob>(
      `/repos/${REPOSITORY}/git/blobs/${sha}`,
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

  async publishReport(
    report: string,
    inspectedSha: string,
  ): Promise<string> {
    // Always base the report commit on the latest main branch.
    const latest = await this.request<{ object: { sha: string } }>(
      `/repos/${REPOSITORY}/git/ref/heads/${BRANCH}`,
    );

    const latestSha = latest.object.sha;
    const latestCommit = await this.getCommit(latestSha);

    const blob = await this.request<{ sha: string }>(
      `/repos/${REPOSITORY}/git/blobs`,
      {
        method: "POST",
        body: JSON.stringify({
          content: report,
          encoding: "utf-8",
        }),
      },
    );

    const tree = await this.request<{ sha: string }>(
      `/repos/${REPOSITORY}/git/trees`,
      {
        method: "POST",
        body: JSON.stringify({
          base_tree: latestCommit.commit.tree.sha,
          tree: [
            {
              path: "MIGGY-OUT.html",
              mode: "100644",
              type: "blob",
              sha: blob.sha,
            },
          ],
        }),
      },
    );

    const commit = await this.request<{ sha: string }>(
      `/repos/${REPOSITORY}/git/commits`,
      {
        method: "POST",
        body: JSON.stringify({
          message:
            `Update MIGGY-OUT.html for ${inspectedSha}\n\n` +
            "Automated-By: Masterton Worker",
          tree: tree.sha,
          parents: [latestSha],
        }),
      },
    );

    // Non-force update. If main moved in the meantime,
    // GitHub rejects the update instead of overwriting changes.
    await this.request(
      `/repos/${REPOSITORY}/git/refs/heads/${BRANCH}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          sha: commit.sha,
          force: false,
        }),
      },
    );

    return commit.sha;
  }

  async getBranch(): Promise<{ commit: { sha: string } }> {
    return this.request(
      `/repos/${REPOSITORY}/branches/${BRANCH}`,
    );
  }
}
