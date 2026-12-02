# actions

One phone-friendly dashboard for every GitHub Actions workflow you own: all runs and logs in one list, run or re-run from the app, and cron-style schedules. Runs on Cloudflare Workers free plan at `actions.amit.is-a.dev`. No card needed anywhere.

- **Runs:** live via webhooks, with history backfilled. Filter by failed, running, passed.
- **Logs:** read per job from GitHub, plus an optional permanent copy in a private Hugging Face bucket.
- **Control:** run now (with branch and inputs), re-run, re-run failed jobs, cancel.
- **Schedules:** cron jobs kept in the dashboard, in your timezone. A job's workflow needs `workflow_dispatch:`.
- **Alerts:** failed runs post to a Discord webhook (optional). Private repo names are never sent.
- **Login:** Sign in with GitHub, restricted to one user ID. Webhooks need a valid signature.

## How it fits together

```
GitHub ──webhook──▶ Worker ──▶ D1 (runs, workflows, schedules)
                      ▲  │
 browser ◀── UI/API ──┘  └─ cron every minute: due schedules → workflow_dispatch
 GitHub Action (every 6h) ─▶ Worker hands out log URLs ─▶ gzip + scrub ─▶ private HF bucket
```

## Setup (about 20 minutes, once)

1. **Cloudflare:** `npm i`, then `npx wrangler login` and `npx wrangler d1 create actions`. Paste the printed `database_id` into `wrangler.jsonc`. Check `ALLOWED_USER_ID` (your numeric GitHub id) and `TZ_OFFSET_MINUTES` (330 for IST).
2. **API token for deploys:** Cloudflare dashboard → My Profile → API Tokens → "Edit Cloudflare Workers" template, plus *D1: Edit*. Save it as repo secret `CLOUDFLARE_API_TOKEN`, and your account id as `CLOUDFLARE_ACCOUNT_ID`.
3. **GitHub App** (Settings → Developer settings → GitHub Apps → New):
   - Callback URL: `https://actions.amit.is-a.dev/auth/callback`
   - Webhook URL: `https://actions.amit.is-a.dev/webhook`, with a random webhook secret
   - Repository permissions: **Actions: Read and write**, Metadata: Read
   - Subscribe to events: **Workflow run**
   - Installable: only on your account
   - Then generate a client secret and a private key (`.pem`), and install the app on all repositories.
4. **First deploy:** merge this PR (the Deploy workflow runs migrations and deploys), or run `npx wrangler deploy` locally.
5. **Worker secrets** (`npx wrangler secret put NAME`, paste when asked, never commit them):
   `SESSION_SECRET` (`openssl rand -hex 32`), `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_WEBHOOK_SECRET`, and optionally `DISCORD_WEBHOOK_URL`.
6. **Log archive (optional):** create a **private** bucket on Hugging Face. Set `HF_BUCKET` (`name/bucket`) in `wrangler.jsonc`. Add Worker secrets `HF_TOKEN` (a write-capable token) and `ARCHIVE_TOKEN` (random string). Add repo secrets `ARCHIVE_TOKEN` and `HF_TOKEN` with the same values, and repo variable `HF_BUCKET`.
7. Open the site, sign in, go to **Status → Sync now**.

## Moving a schedule here

Add `workflow_dispatch:` to the workflow, remove its `schedule:` block (or it will run twice), then Workflows → the workflow → Schedule.

## Notes and limits

- Free plan: 5 cron triggers per account (this uses one), 10 ms CPU and 50 outbound requests per call. Sync works in small steps for that reason.
- GitHub keeps logs about 90 days; the archiver picks up runs from the last 85 days.
- Scrubbing of archived logs is best effort (common token shapes). Keep the bucket private.
- Scheduling runs at most once a minute and is best effort: if Cloudflare skips a tick, the job runs on the next one.

## Development

```
cp .dev.vars.example .dev.vars   # fake values are fine for the UI
npm run dev                      # local Worker + local D1
npm run check && npm test
```
