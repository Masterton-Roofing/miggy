
import type { Env, PushJob } from "./types";
import { handleGitHubWebhook } from "./webhook";
import { processPushJob } from "./processor";
import { GitHubApiError } from "./github";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      return Response.json({
        ok: true,
        service: "masterton-worker",
      });
    }

    if (url.pathname === "/webhooks/github") {
      return handleGitHubWebhook(request, env);
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  },

  async queue(batch: MessageBatch<PushJob>, env: Env): Promise<void> {
    for (const message of batch.messages) {
      const job = message.body;

      try {
        await processPushJob(job, env);
        message.ack();
      } catch (error) {
        console.error("Job processing failed", {
          jobId: job.id,
          error: error instanceof Error ? error.message : String(error),
        });

        const transient = error instanceof GitHubApiError
          ? error.transient
          : error instanceof Error && /timeout|temporar|network|fetch/i.test(error.message);
        const status = transient ? "queue_error" : "failed";
        await env.DB.prepare(
          `UPDATE jobs SET status = ?,
           error_message = ?,
           updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        ).bind(
          status,
          error instanceof Error ? error.message.slice(0, 2000) : "Processing failed",
          job.id,
        ).run();

        // Let Cloudflare Queues retry the job.
        if (transient) {
          message.retry();
        } else {
          message.ack();
        }
      }
    }
  },
} satisfies ExportedHandler<Env, PushJob>;
