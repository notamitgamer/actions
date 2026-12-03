# actions

One phone-friendly dashboard for every GitHub Actions workflow you own: all runs and logs in one list, with pass rates, failures and history. Runs on the Cloudflare Workers free plan at `actions.amit.is-a.dev`. No card needed anywhere.

The dashboard is **read-only**. It never starts, re-runs, cancels or schedules anything. To trigger a workflow, tap the bolt button and GitHub's own *Run workflow* page opens.

- **Runs:** 7-day chart, filters (failed, running, passed, per repo), grouped by day, newest first.
- **Run detail:** jobs, the failed step, and per-job logs with errors highlighted.
- **Workflows:** every workflow with its last 14 results; bolt button opens GitHub to trigger it.
- **Always fresh:** webhooks update instantly, and a once-a-minute check backs them up. The refresh button checks GitHub right now.
- **Optional:** failure alerts to Discord, permanent log copies in a private Hugging Face bucket.
- **Login:** Sign in with GitHub, restricted to one user ID. Webhooks need a valid signature.
- **Install it:** open the site in Chrome and choose *Install app*.

## How it fits together

```
GitHub ──webhook (instant)──▶ Worker ──▶ D1 (runs, workflows)
GitHub ◀──poll every minute (ETag, mostly 304)── Worker
browser ◀── UI + API ── Worker
GitHub Action (every 6h) ─▶ Worker hands out log URLs ─▶ gzip + scrub ─▶ private HF bucket
```

## Setup (once)

1. **Cloudflare:** `npm ci`, `npx wrangler login`, `npx wrangler d1 create actions`. Put the printed `database_id` in `wrangler.jsonc`. It is an identifier, not a secret. Check `ALLOWED_USER_ID` (your numeric GitHub id) and `TZ_OFFSET_MINUTES` (330 for IST).
2. **Deploy token:** Cloudflare dashboard → My Profile → API Tokens → "Edit Cloudflare Workers" template, plus *Account → D1 → Edit*, and include your zone. Save it as repo secret `CLOUDFLARE_API_TOKEN`, and your account id as `CLOUDFLARE_ACCOUNT_ID`.
3. **GitHub App** (Settings → Developer settings → GitHub Apps → New):
   - Callback URL: `https://actions.amit.is-a.dev/auth/callback`
   - Webhook URL: `https://actions.amit.is-a.dev/webhook`, with a random webhook secret
   - Repository permissions: **Actions: Read-only**, Metadata: Read-only. Nothing more is needed.
   - Subscribe to events: **Workflow run**
   - Installable: only on your account
   - Generate a client secret and a private key (`.pem`), then install the app on all repositories.
4. **Deploy:** merging to `main` runs the Deploy workflow (migrations, then deploy).
5. **Worker secrets** (`npx wrangler secret put NAME`, never commit them): `SESSION_SECRET` (`openssl rand -hex 32`), `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY` (the whole `.pem`), `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_WEBHOOK_SECRET`, optionally `DISCORD_WEBHOOK_URL`.
6. **Log archive (optional):** create a **private** Hugging Face bucket. Set `HF_BUCKET` (`name/bucket`) in `wrangler.jsonc`. Add Worker secrets `HF_TOKEN` and `ARCHIVE_TOKEN`; add repo secrets `ARCHIVE_TOKEN` and `HF_TOKEN` with the same values and repo variable `HF_BUCKET`.
7. Open the site, sign in, then **Status → Sync now**.

## If data looks stale

Open **Status**. *Webhooks* shows when the last one arrived. If it says "never received", open your GitHub App → Advanced → Recent deliveries: a red 401 means the webhook secret differs from the Worker's `GITHUB_WEBHOOK_SECRET`; an empty list means the webhook URL is wrong, the webhook is not active, or the *Workflow run* event is not ticked. The dashboard keeps updating by polling in the meantime, and the refresh button checks GitHub immediately.

## Notes and limits

- Free plan: 10 ms CPU and 50 outbound requests per call, so sync works in small steps and unchanged repos answer from GitHub's ETag cache.
- New repos import their last ~300 runs gradually, two repos per minute.
- GitHub keeps logs about 90 days; the archiver picks up runs from the last 85 days. Scrubbing of archived logs is best effort, so keep the bucket private.
- Font: Noto Sans Mono, self-hosted (SIL Open Font License, see `public/fonts/`).

## Development

```
cp .dev.vars.example .dev.vars        # fake values are fine
node scripts/mock-github.mjs          # pretend GitHub on :9999 (set GITHUB_API_URL in .dev.vars)
npm run dev                           # local Worker + local D1
npm run check && npm test
```
`curl -X POST localhost:9999/__tick` makes the mock produce a new run, to watch polling pick it up.
