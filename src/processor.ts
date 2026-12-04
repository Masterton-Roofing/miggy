
import type { Env, InspectionIssue, PushJob } from "./types";
import { GitHubClient } from "./github";
import { generateReport, inspectRepository } from "./report";
import { GitHubApiError } from "./github";

export async function processPushJob(
  job: PushJob,
  env: Env,
): Promise<void> {
  await env.DB.prepare(
    `UPDATE jobs SET attempt_count = attempt_count + 1,
     updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
  ).bind(job.id).run();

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

  const github = new GitHubClient(env, job.repository, job.branch);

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

  const inspection = await inspectRepository(
    tree.tree,
    (files) => github.getBlobBatch(job.commitSha, files),
    job.language,
  );

  issues.push(...inspection.issues);

  const report = generateReport(
    {
      commitSha: job.commitSha,
      sender: job.sender,
      author: commit.commit.author?.name ?? job.sender,
      project: job.project,
      language: job.language,
      fileCount,
      inspectedFiles: inspection.inspectedFiles,
      issues,
      checkResults: inspection.checkResults,
    },
  );

  await env.DB.prepare(
    `UPDATE jobs SET status = 'publishing_report',
     updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
  ).bind(job.id).run();

  const publication = await github.publishReport(
    report,
    job.commitSha,
  );

  await env.DB.prepare(
    `UPDATE jobs SET status = 'completed',
     report_commit_sha = ?,
     findings_count = ?,
     inspected_files_count = ?,
     error_message = NULL,
     updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
  ).bind(
    publication.commitSha,
    issues.length,
    inspection.inspectedFiles,
    job.id,
  ).run();

  console.log(JSON.stringify({
    event: "inspection_completed",
    jobId: job.id,
    inspectedCommit: job.commitSha,
    reportCommit: publication.commitSha,
    duplicateReport: publication.duplicate,
    issueCount: issues.length,
  }));
}
