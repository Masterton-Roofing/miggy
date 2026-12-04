# MiggyBot

A quick and easy way to perform code chores and generate checksheets.

---

For a complete Cloudflare deployment runbook, see [docs/CLOUDFLARE_DEPLOYMENT.md](docs/CLOUDFLARE_DEPLOYMENT.md).

Cloudflare Worker that inspects pushes in multiple configured GitHub projects, generates a standalone `.miggy/MIGGY-OUT.html`, and commits it to each project's configured main branch.

## Project configuration

Add `.miggy/miggy.yml` to every project:

```yaml
project: owner/project
language: PHP
branch: main
enabled: true
```

- `project`: exact `owner/repository` name.
- `language`: primary language or technology.
- `branch`: configured main branch; pushes to other branches are ignored.
- `enabled`: set `false` to disable inspection.

The configuration is loaded from the exact triggering commit.

## Local setup

```powershell
npm.cmd install
npx.cmd wrangler queues create masterton-worker-jobs
npx.cmd wrangler queues create masterton-worker-jobs-dlq
npx.cmd wrangler d1 create masterton-worker
```

Copy the returned D1 database ID into `wrangler.toml`, replacing `REPLACE_WITH_D1_DATABASE_ID`.

Apply migrations:

```powershell
npx.cmd wrangler d1 migrations apply masterton-worker --local
npx.cmd wrangler d1 migrations apply masterton-worker --remote
```

Create `.dev.vars` from `.dev.vars.example` and set a long random webhook secret plus a fine-grained GitHub token. `.dev.vars` is ignored by Git.

Run checks and development server:

```powershell
npm.cmd run cf-typegen
npm.cmd run typecheck
npm.cmd test
npm.cmd run test:grammars
npm.cmd run dev
```

## Cloudflare secrets

```powershell
npx.cmd wrangler secret put GITHUB_TOKEN
npx.cmd wrangler secret put GITHUB_WEBHOOK_SECRET
```

The fine-grained GitHub token must have **Contents: Read and write** and **Metadata: Read-only** permissions for every project listed in `.miggy/miggy.yml`. One token cannot grant access to repositories outside its selected scope.

## GitHub webhook

Configure the webhook on every project repository under Settings → Webhooks:

- Payload URL: `https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev/webhooks/github`
- Content type: `application/json`
- Secret: the exact value stored as `GITHUB_WEBHOOK_SECRET`
- Events: **Just the push event**
- Active: enabled

## Deploy

```powershell
npm.cmd run deploy
```

Do not deploy until the remote D1 migrations and secrets have been configured.

## Verify

1. Push a human commit to the configured branch.
2. Check the Worker logs for `inspection_completed` and `job completed`.
3. Open `https://github.com/OWNER/PROJECT/blob/BRANCH/.miggy/MIGGY-OUT.html`, using that project's configured branch.
4. Confirm the report commit's message and that the report's inspected SHA is the triggering human commit.

## Checks

The report includes syntax checks for C, C++, CSS, Haxe, Java, PHP, Python, TypeScript, and TSX, plus English spellchecking of Markdown/docs, visible HTML/PHP text and attributes, and comments, docstrings, and strings in supported source files. Code blocks, URLs, and common identifiers are skipped. The bundled dictionary is US English; add project-specific terms to `.miggy/spell-words.txt`, one word per line, with `#` comments on their own lines. Spellchecking is advisory and bounded to 20,000 words and 100 findings per commit. Syntax checks do not perform type checking or full language-specific linting. Supported source, markup, and documentation contents are fetched in batches to stay within the Worker subrequest limit; at most 300 files are inspected. The report is published at `.miggy/MIGGY-OUT.html`; an existing root `MIGGY-OUT.html` is removed on the first successful publication.

## Publishing

Publication reads the exact triggering commit for inspection, reads the latest configured branch SHA for publication, updates `.miggy/MIGGY-OUT.html`, and updates that branch without force-pushing. A legacy root `MIGGY-OUT.html` is removed as part of the first successful publication. A reference conflict is retried against the newest branch SHA; identical report content produces no commit.
