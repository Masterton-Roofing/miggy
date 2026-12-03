import type { Env, PushJob } from "./types";
import { handleGitHubWebhook } from "./webhook";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") {
      return Response.json({ ok: true, service: "masterton-worker" });
    }
    if (url.pathname === "/webhooks/github") return handleGitHubWebhook(request, env);
    return Response.json({ error: "Not found" }, { status: 404 });
  },

  async queue(batch: MessageBatch<PushJob>, env: Env): Promise<void> {
    for (const message of batch.messages) {
      const job = message.body;
      await env.DB.prepare(
        `UPDATE jobs SET status = 'received', updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'queued'`,
      ).bind(job.id).run();
      message.ack();
    }
  },
} satisfies ExportedHandler<Env, PushJob>;
