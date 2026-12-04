import type { Env } from "./types";
import { GitHubClient } from "./github";

export async function testGitHub(env: Env): Promise<Response> {
  try {
    const github = new GitHubClient(env, "mastertonroofing/frontend", "master");
    const branch = await github.getBranch();

    return Response.json({
      ok: true,
      repository: "Masterton-Roofing/frontend",
      latestCommit: branch.commit.sha,
      message: "GitHub authentication successful",
    });
  } catch (error) {
    return Response.json({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }, { status: 500 });
  }
}