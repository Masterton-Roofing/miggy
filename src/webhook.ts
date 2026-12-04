
import type { Env, GitHubPushPayload, PushJob } from "./types";
import { verifyGitHubSignature } from "./security";

const ALLOWED_REPOSITORY = "Masterton-Roofing/frontend";
const ALLOWED_BRANCH = "main";
const ALLOWED_BRANCH_REF = `refs/heads/${ALLOWED_BRANCH}`;
const MAX_BODY_BYTES = 1_000_000;

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}

function isBotCommit(payload: GitHubPushPayload): boolean {
  const messages = [
    payload.head_commit?.message ?? "",
    ...(payload.commits ?? []).map((commit) => commit.message ?? ""),
  ];

  return messages.some((message) =>
    message.includes("Automated-By: Masterton Worker"),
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

  if (
    repository !== ALLOWED_REPOSITORY ||
    ref !== ALLOWED_BRANCH_REF
  ) {
    return json({
      accepted: true,
      ignored: true,
      reason: "Repository or branch is not configured",
    }, 202);
  }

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

  const sender = payload.sender?.login ?? "unknown";
  const botCommit = isBotCommit(payload);

  let id = crypto.randomUUID();

  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO jobs
      (id, delivery_id, event_type, repository, branch, commit_sha,
       sender, is_bot_commit, status, payload_json)
      VALUES (?, ?, 'push', ?, ?, ?, ?, ?, 'queued', ?)`,
  )
    .bind(
      id,
      deliveryId,
      repository,
      ALLOWED_BRANCH,
      commitSha,
      sender,
      botCommit ? 1 : 0,
      rawBody,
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
    branch: ALLOWED_BRANCH,
    commitSha,
    sender,
    isBotCommit: botCommit,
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
