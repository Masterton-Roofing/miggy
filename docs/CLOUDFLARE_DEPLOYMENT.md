# Deploying Masterton Worker to Cloudflare Workers

This guide deploys the Worker, D1 database, queues, secrets, and GitHub webhooks for projects configured with `.miggy/miggy.yml`.

Do not paste tokens or webhook secrets into source files or chat.

## 1. Prerequisites

- A Cloudflare account with Workers, D1, and Queues access.
- Node.js and npm.
- Wrangler installed by this project.
- Repository administration access for every project that uses Miggy.
- A GitHub fine-grained personal access token.

Install dependencies:

```powershell
cd C:\Users\Meowcat\miggy\miggy
npm.cmd install
```

Authenticate Wrangler:

```powershell
npx.cmd wrangler login
npx.cmd wrangler whoami
```

## 2. Create Cloudflare resources

Create the D1 database:

```powershell
npx.cmd wrangler d1 create masterton-worker
```

Copy the returned `database_id` into `wrangler.toml`:

```toml
[[d1_databases]]
binding = "DB"
database_name = "masterton-worker"
database_id = "YOUR_DATABASE_ID"
```

Create the queue and dead-letter queue:

```powershell
npx.cmd wrangler queues create masterton-worker-jobs
npx.cmd wrangler queues create masterton-worker-jobs-dlq
```

Confirm the bindings in `wrangler.toml`:

```toml
[[queues.producers]]
binding = "JOBS"
queue = "masterton-worker-jobs"

[[queues.consumers]]
queue = "masterton-worker-jobs"
max_batch_size = 10
max_batch_timeout = 5
max_retries = 5
dead_letter_queue = "masterton-worker-jobs-dlq"
```

Do not recreate resources that already exist.

## 3. Apply D1 migrations

Test migrations locally:

```powershell
npx.cmd wrangler d1 migrations apply masterton-worker --local
```

Apply migrations to the remote database:

```powershell
npx.cmd wrangler d1 migrations apply masterton-worker --remote
```

Verify the migration status:

```powershell
npx.cmd wrangler d1 migrations list masterton-worker --remote
```

## 4. Configure Worker secrets

Set the GitHub API token:

```powershell
npx.cmd wrangler secret put GITHUB_TOKEN
```

Set the webhook signing secret:

```powershell
npx.cmd wrangler secret put GITHUB_WEBHOOK_SECRET
```

Use a long random value for `GITHUB_WEBHOOK_SECRET` and keep it identical in every GitHub webhook.

### GitHub token permissions

Create a fine-grained personal access token and select every repository that should be inspected:

- Contents: **Read and write**
- Metadata: **Read-only**

The token must not use an organization-wide or account-wide scope unless deliberately approved.

## 5. Configure project files

Add `.miggy/miggy.yml` to the configured branch of each repository:

```yaml
project: owner/project
language: PHP
branch: main
enabled: true
```

- `project` must exactly match `owner/repository`.
- `branch` must match the branch receiving human pushes.
- `enabled: false` disables processing for that project.
- The configuration is read from the exact triggering commit.

## 6. Configure GitHub webhooks

Repeat this setup for every repository:

1. Open repository **Settings** → **Webhooks** → **Add webhook**.
2. Set the payload URL to:

   ```text
   https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev/webhooks/github
   ```

3. Set **Content type** to `application/json`.
4. Enter the same value configured as `GITHUB_WEBHOOK_SECRET`.
5. Select **Just the push event**.
6. Enable **Active**.
7. Save the webhook.

Push events from repositories or branches not accepted by `.miggy/miggy.yml` are ignored.

## 7. Validate locally

Optional local setup:

```powershell
Copy-Item .dev.vars.example .dev.vars
npm.cmd run dev
```

Set real local values inside `.dev.vars`. This file is ignored by Git.

Run validation before deployment:

```powershell
npm.cmd run typecheck
npm.cmd test
npm.cmd run cf-typegen
```

Check the local health endpoint:

```text
http://localhost:8787/health
```

## 8. Deploy

Deploy the Worker:

```powershell
npm.cmd run deploy
```

Wrangler prints the deployed Worker URL. Test it:

```powershell
Invoke-RestMethod "https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev/health"
```

The expected response is JSON containing:

```json
{
  "ok": true,
  "service": "masterton-worker"
}
```

## 9. Test a real push

1. Push a normal human commit to the configured branch.
2. Open the repository webhook recent-deliveries page.
3. Confirm a successful `202` response.
4. Inspect Cloudflare Workers logs:

   ```powershell
   npx.cmd wrangler tail masterton-worker
   ```

5. Confirm the report was committed as `.miggy/MIGGY-OUT.html`.
6. Open:

   ```text
   https://github.com/OWNER/PROJECT/blob/BRANCH/.miggy/MIGGY-OUT.html
   ```

The report should identify the inspected triggering commit. That commit may differ from the latest branch commit. The first successful publication removes a legacy root `MIGGY-OUT.html`, if one exists.

Bot commits contain:

```text
Automated-By: Masterton Worker
```

They are ignored and do not create another report.

## 10. Queue and failure checks

The queue name is `masterton-worker-jobs`. Its dead-letter queue is `masterton-worker-jobs-dlq`.

Check queue behavior and Worker failures from the Cloudflare dashboard:

- Workers & Pages → Masterton Worker → Logs
- Workers & Pages → Queues
- Storage & Databases → D1 → `masterton-worker` → Console

Useful D1 query:

```sql
SELECT id, delivery_id, repository, branch, commit_sha,
       status, report_commit_sha, findings_count, error_message,
       updated_at
FROM jobs
ORDER BY updated_at DESC
LIMIT 50;
```

## 11. Updating deployment

After source changes:

```powershell
npm.cmd run typecheck
npm.cmd test
npx.cmd wrangler d1 migrations apply masterton-worker --remote
npm.cmd run deploy
```

## 12. Rollback

To stop accepting webhooks, deactivate their GitHub webhook entries or set `enabled: false` in each repository's `.miggy/miggy.yml`.

To roll back source code, deploy the previously known-good Worker revision through the Cloudflare dashboard or redeploy the known-good Git commit. Do not remove D1 migrations or queue bindings without a database backup and an explicit rollback plan.
