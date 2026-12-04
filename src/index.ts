
import type { Env, PushJob } from "./types";
import { handleGitHubWebhook } from "./webhook";
import { processPushJob } from "./processor";
import { testGitHub } from "./github-test";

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

    if (url.pathname === "/test-github" && request.method === "GET") {
      return testGitHub(env);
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

        await env.DB.prepare(
          `UPDATE jobs SET status = 'failed',
           updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        ).bind(job.id).run();

        // Let Cloudflare Queues retry the job.
        message.retry();
      }
    }
  },
} satisfies ExportedHandler<Env, PushJob>;
