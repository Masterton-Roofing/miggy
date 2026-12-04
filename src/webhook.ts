
import type { Env, GitHubPushPayload, PushJob } from "./types";
import { verifyGitHubSignature } from "./security";
import { GitHubClient } from "./github";
import { MiggyConfigError, parseMiggyConfig } from "./config";
const MAX_BODY_BYTES = 1_000_000;

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}

export function isBotCommit(payload: GitHubPushPayload): boolean {
  const messages = [
    payload.head_commit?.message ?? "",
    ...(payload.commits ?? []).map((commit) => commit.message ?? ""),
  ];

  return messages.some((message) =>
    /^Automated-By:\s*Masterton Worker$/mi.test(message),
  );
}

export async function handleGitHubWebhook(
  request: Request,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  const contentLength = Number(
    request.headers.get("content-length") ?? "0",
  );

  if (contentLength > MAX_BODY_BYTES) {
    return json({ error: "Payload too large" }, 413);
  }

  const rawBody = await request.text();

  if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
    return json({ error: "Payload too large" }, 413);
  }

  const valid = await verifyGitHubSignature(
    env.GITHUB_WEBHOOK_SECRET,
    rawBody,
    request.headers.get("x-hub-signature-256"),
  );

  if (!valid) {
    return json({ error: "Invalid webhook signature" }, 401);
  }

  const event = request.headers.get("x-github-event");
  const deliveryId = request.headers.get("x-github-delivery");

  if (!deliveryId) {
    return json({ error: "Missing delivery ID" }, 400);
  }

  if (event !== "push") {
    return json({
      accepted: true,
      ignored: true,
      reason: "Unsupported event",
    }, 202);
  }

  let payload: GitHubPushPayload;

  try {
    payload = JSON.parse(rawBody) as GitHubPushPayload;
  } catch {
    return json({ error: "Invalid JSON payload" }, 400);
  }

  const repository = payload.repository?.full_name;
  const ref = payload.ref;
  const commitSha = payload.after;

  if (!commitSha || !/^[a-f0-9]{40}$/i.test(commitSha)) {
    return json({ error: "Invalid commit SHA" }, 400);
  }

  // A zero sha means the main branch was deleted.
  if (/^0{40}$/i.test(commitSha)) {
    return json({
      accepted: true,
      ignored: true,
      reason: "Branch deletion"
    });
  }

  if (!repository || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    return json({ error: "Invalid repository" }, 400);
  }

  let config;
  try {
    const github = new GitHubClient(env, repository);
    const commit = await github.getCommit(commitSha);
    const tree = await github.getTree(commit.commit.tree.sha);
    const configEntry = tree.tree.find(
      (entry) => entry.path === ".miggy/miggy.yml" && entry.type === "blob",
    );
    if (!configEntry) {
      throw new MiggyConfigError(".miggy/miggy.yml was not found in the triggering commit");
    }
    const yaml = await github.getBlob(configEntry.sha);
    config = parseMiggyConfig(yaml, repository);
  } catch (error) {
    console.error(JSON.stringify({
      event: "webhook_rejected",
      deliveryId,
      repository,
      inspectedCommit: commitSha,
      error: error instanceof Error ? error.message.slice(0, 500) : "Configuration error",
    }));
    return json({
      accepted: false,
      error: "Invalid or unavailable Miggy configuration",
    }, 400);
  }

  if (!config.enabled) {
    return json({
      accepted: true,
      ignored: true,
      reason: "Miggy inspection disabled by project configuration",
    }, 202);
  }

  if (ref !== `refs/heads/${config.branch}`) {
    return json({
      accepted: true,
      ignored: true,
      reason: "Push did not target the configured branch",
    }, 202);
  }

  const sender = payload.sender?.login ?? "unknown";
  const botCommit = isBotCommit(payload);

  let id = crypto.randomUUID();

  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO jobs
      (id, delivery_id, event_type, repository, branch, commit_sha,
       sender, is_bot_commit, status, payload_json, language, project)
      VALUES (?, ?, 'push', ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`,
  )
    .bind(
      id,
      deliveryId,
      repository,
      config.branch,
      commitSha,
      sender,
      botCommit ? 1 : 0,
      rawBody,
      config.language,
      config.project,
    )
    .run();

  if (inserted.meta.changes === 0) {
    const existing = await env.DB.prepare(
      `SELECT id, status FROM jobs WHERE delivery_id = ?`,
    )
      .bind(deliveryId)
      .first<{ id: string; status: string }>();

    if (!existing) {
      return json({ error: "Could not retrieve existing job" }, 500);
    }

    if (existing.status !== "queue_error") {
      return json({ accepted: true, duplicate: true }, 202);
    }

    // Claim the failed job for another queue attempt.
    const claimed = await env.DB.prepare(
      `UPDATE jobs SET status = 'queued',
       updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status = 'queue_error'`,
    )
      .bind(existing.id)
      .run();

    if (claimed.meta.changes === 0) {
      return json({ accepted: true, duplicate: true }, 202);
    }

    id = existing.id;
  }

  const job: PushJob = {
    id,
    deliveryId,
    repository,
    branch: config.branch,
    commitSha,
    sender,
    isBotCommit: botCommit,
    language: config.language,
    project: config.project,
    eventType: "push",
    payload,
  };

  try {
    await env.JOBS.send(job);
  } catch {
    await env.DB.prepare(
      `UPDATE jobs SET status = 'queue_error',
       updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status = 'queued'`,
    )
      .bind(id)
      .run();

    return json({ error: "Could not enqueue job" }, 503);
  }

  return json({
    accepted: true,
    jobId: id,
    retried: inserted.meta.changes === 0,
  }, 202);
}
