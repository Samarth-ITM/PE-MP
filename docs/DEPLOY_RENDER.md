# Deploying to Render (staging, free tier)

`render.yaml` creates three resources:

| Resource | Type | Notes |
|---|---|---|
| `reliability-monitor` | Static Site | Dashboard and landing page. `/api/*` is rewritten to the API, so the session cookie stays first-party. |
| `reliability-monitor-api` | Web Service (Node) | Express API and the webhook receiver (`/webhooks/n8n`, `/webhooks/zapier`). |
| `reliability-monitor-db` | PostgreSQL | All data. Tables are created on first start by the built-in migrations. |

## 1. Create the Blueprint

1. Render dashboard → **New → Blueprint**.
2. Connect GitHub if asked, then pick this repository and the deploy branch.
3. Render reads `render.yaml`. Fill in the `sync: false` values it asks for:
   - `DASHBOARD_URL`: the static site URL, e.g. `https://reliability-monitor.onrender.com`. You can leave it blank and fill it in after the first deploy.
   - `N8N_BASE_URL`: your n8n instance, e.g. `https://<name>.app.n8n.cloud`.
   - `RETRY_CALLBACK_WORKFLOWS_JSON` / `RETRY_CALLBACK_SECRET`: leave blank unless you set up an n8n retry webhook. Without them, retries show as "not set up".
4. Click **Apply**. Render generates `SETTINGS_ENCRYPTION_KEY`, `N8N_WEBHOOK_SECRET` and `ZAPIER_WEBHOOK_SECRET`.

If Render gives the API a hostname other than `reliability-monitor-api.onrender.com`, edit the `destination` of the `/api/*` rewrite in `render.yaml` (or in the static site's **Redirects/Rewrites** settings) to match.

## 2. Create your account

Right after the first deploy, open the static site → **Get started** and create your account with your name, email and password. The first account becomes the owner.

Sign-up stays closed after that (`ALLOW_SIGNUP=false`). Every account shares one workspace; per-user isolation is not built, so don't open sign-up to the public.

## 3. Add keys

On the dashboard's **Setup** page, add the Gemini API key and the Telegram bot token and chat ID. They're stored encrypted with `SETTINGS_ENCRYPTION_KEY` and are never shown again.

## 4. Point workflows at Render

- **n8n**: in the reporting HTTP Request node, set the URL to `https://<api-host>/webhooks/n8n`. Set the Header Auth credential `x-webhook-secret` to the value of `N8N_WEBHOOK_SECRET`.
- **Zapier**: in the Webhooks by Zapier "Custom Request" step, set the URL to `https://<api-host>/webhooks/zapier` and add the header `x-webhook-secret` with the value of `ZAPIER_WEBHOOK_SECRET`.

The dashboard's Setup page shows these exact URLs, ready to copy, and says where to find the secrets.

## Free-tier limits

- **The API sleeps after 15 minutes without traffic.** The first request after that takes about a minute. A webhook sent while it's waking up may time out on the sender's side, so turn on retry-on-failure in the n8n/Zapier reporting step. While asleep, the retry and overdue workers don't run.
- **The free PostgreSQL database expires 30 days after creation** (14 days' grace, then it's deleted) and has no backups. Upgrade the database or export it before then, e.g. `pg_dump "$DATABASE_URL" > backup.sql` from a machine with access.
- The container's disk is ephemeral. Nothing is stored on it: data lives in PostgreSQL and the encryption key in an environment variable.

## Verifying a deploy

```bash
curl -s https://<api-host>/health            # {"status":"ok",...,"database":{"connected":true,...}}
curl -s -o /dev/null -w '%{http_code}\n' https://<site-host>/api/workflows   # 401 until signed in
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<api-host>/webhooks/n8n   # 401 without the secret
```

## Running the same build locally against PostgreSQL

```bash
cd backend
DATABASE_URL=postgres://user@localhost:5432/monitor SETTINGS_ENCRYPTION_KEY=$(openssl rand -base64 32) npm start
TEST_DATABASE_URL=postgres://user@localhost:5432/monitor_test npm run test:pg
```
