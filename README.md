# Masterton Worker


## Requirements

- Node.js compatible with the installed Wrangler release
- npm
- Cloudflare account
- Permission to configure a webhook on `mastertonroofing/frontend`

## Setup

Install dependencies:

```sh
npm install
```

Create queues:

```sh
npx wrangler queues create masterton-worker-jobs
npx wrangler queues create masterton-worker-jobs-dlq
```

Create the D1 database:

```sh
npx wrangler d1 create masterton-worker
```

Copy the returned database ID into `wrangler.toml`, replacing `REPLACE_WITH_D1_DATABASE_ID`.

Apply the schema locally and remotely:

```sh
npx wrangler d1 migrations apply masterton-worker --local
npx wrangler d1 migrations apply masterton-worker --remote
```

For local development, copy `.dev.vars.example` to `.dev.vars` and set a long random webhook secret. `.dev.vars` is ignored by Git. For Cloudflare, set the same secret:

```sh
npx wrangler secret put GITHUB_WEBHOOK_SECRET
```

Generate Worker types, type-check and run locally:

```sh
npm run cf-typegen
npm run typecheck
npm run dev
```

Deploy:

```sh
npm run deploy
```

## GitHub webhook

In repository Settings → Webhooks, add:

```text
https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev/webhooks/github
```

Choose `application/json`, use the exact same webhook secret, and select **Just the push event**.

## Endpoints

- `GET /health` - basic health check
- `POST /webhooks/github` - signed GitHub webhook receiver


