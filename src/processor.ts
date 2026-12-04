
import type { Env, InspectionIssue, PushJob } from "./types";
import { GitHubClient } from "./github";
import { generateReport, inspectRepository } from "./report";

export async function processPushJob(
  job: PushJob,
  env: Env,
): Promise<void> {
  if (job.isBotCommit) {
    await env.DB.prepare(
      `UPDATE jobs SET status = 'ignored_bot_commit',
       updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
    ).bind(job.id).run();

    return;
  }

  await env.DB.prepare(
    `UPDATE jobs SET status = 'inspecting',
     updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
  ).bind(job.id).run();

  const github = new GitHubClient(env);

  // Retrieve the exact commit that triggered this inspection.
  const commit = await github.getCommit(job.commitSha);
  const tree = await github.getTree(commit.commit.tree.sha);

  const issues: InspectionIssue[] = [];

  if (tree.truncated) {
    issues.push({
      severity: "warning",
      check: "Repository scan",
      message: "GitHub returned a truncated file tree. Not every repository file could be inspected.",
      suggestion: "A future version can inspect large repositories in smaller directory batches.",
    });
  }

  const fileCount = tree.tree.filter(
    (entry) => entry.type === "blob",
  ).length;

  const findings = await inspectRepository(
    tree.tree,
    (sha) => github.getBlob(sha),
  );

  issues.push(...findings);

  const report = generateReport(
    job.commitSha,
    job.sender,
    fileCount,
    issues,
  );

  await env.DB.prepare(
    `UPDATE jobs SET status = 'publishing_report',
     updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
  ).bind(job.id).run();

  const reportCommit = await github.publishReport(
    report,
    job.commitSha,
  );

  await env.DB.prepare(
    `UPDATE jobs SET status = 'completed',
     updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
  ).bind(job.id).run();

  console.log(JSON.stringify({
    event: "inspection_completed",
    jobId: job.id,
    inspectedCommit: job.commitSha,
    reportCommit,
    issueCount: issues.length,
  }));
}
