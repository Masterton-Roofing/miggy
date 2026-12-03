# Masterton Worker

Cloudflare-native automation foundation for `mastertonroofing/frontend`.

## Included in this first stage

- GitHub `push` webhook endpoint.
- HMAC SHA-256 signature verification before JSON parsing.
- Strict allow-list for `mastertonroofing/frontend` and `master`.
- GitHub delivery ID deduplication in D1.
- Queue-based asynchronous handoff.
- Bot commit marker detection for future maintenance-loop prevention.
- `GET /health` endpoint.

The queue consumer currently records receipt only. It does not modify GitHub or deploy anything yet.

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

For local development, copy `.dev.vars.example` to `.dev.vars` and set a long random webhook secret. For Cloudflare, set the same secret:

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

## Security notes

- Never commit `.dev.vars`, PATs, or other secrets.
- The GitHub PAT is deliberately not included yet. It will be added when GitHub API operations are implemented.
- The webhook secret and GitHub PAT are separate credentials.
- This first stage does not perform maintenance commits or deployments.
