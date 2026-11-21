# Masheed × LeapAI — Snapchat lead webhook

Node.js service that receives Snapchat Lead Generation form submissions, verifies Snap’s HMAC signature, skips duplicate `lead_id`s, and appends each lead to a JSONL file.

Requires **Node.js 18+** (no npm packages) or **Docker**.

---

## Project layout

| File | Purpose |
|------|---------|
| `server.js` | Webhook HTTP server |
| `Dockerfile` | Production image (`node:20-alpine`) |
| `docker-compose.yml` | Build, run, persist leads volume |
| `.env` / `.env.example` | Secrets and port |
| `Masheed-Snap-Webhook.postman_collection.json` | Local simulate + Snap Marketing API setup |
| `leads.jsonl` | Created at runtime (gitignored) |

---

## How it works

```
Snapchat (or Postman)
        │  POST /snap-leads
        │  headers: t, signature
        │  body: JSON lead
        ▼
   server.js
        │  1. HMAC-SHA256(secret, t + "." + rawBody) == signature
        │  2. Parse JSON
        │  3. Skip if lead_id already seen
        │  4. Append one line to leads.jsonl
        ▼
   {"ok":true}
```

**Signature (same as Snap docs):**

```text
expected = hex( HMAC-SHA256( SNAP_HMAC_SECRET,  t + "." + rawBody ) )
```

Compare with the `signature` header (timing-safe). Headers used:

- `t` — timestamp
- `signature` — hex digest

If Snap’s real test lead uses different header names, change `SIGNATURE_HEADER` / `TIMESTAMP_HEADER` at the top of `server.js`.

---

## Endpoints

| Method | Path | Auth | Response |
|--------|------|------|----------|
| `GET` | `/health` | none | `200` `{"ok":true}` |
| `POST` | `/snap-leads` | HMAC headers | `200` `{"ok":true}` |
| other | — | — | `404` |

### `POST /snap-leads` status codes

| Code | Meaning |
|------|---------|
| `200` | Accepted (new or duplicate; duplicates are not written again) |
| `400` | Body is not valid JSON |
| `401` | Missing/invalid `t` or `signature` |
| `404` | Wrong path or method |

### Expected lead payload (fields used)

```json
{
  "lead_id": "…",
  "create_time": "2026-01-01T00:00:00.000Z",
  "form_id": "…",
  "first_name": "…",
  "last_name": "…",
  "phone_number": "+966…",
  "custom_field_1": "Buying",
  "consent_1": true,
  "campaign_name": "…",
  "ad_name": "…"
}
```

Stored line shape in `leads.jsonl`:

```json
{
  "lead_id": "…",
  "received_at": "…",
  "created_at": "…",
  "first_name": "…",
  "last_name": "…",
  "phone": "…",
  "interest": "…",
  "consent": true,
  "source": "snapchat_lead_ad",
  "campaign": "…",
  "ad": "…",
  "form_id": "…"
}
```

`interest` is mapped from `custom_field_1` — change that mapping in `saveLead()` if your form uses another field.

---

## Environment variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `SNAP_HMAC_SECRET` | **yes** | — | `hmacSecret` from Snap when the webhook is created |
| `PORT` | no | `3000` | Listen port |
| `LEADS_FILE` | no | `./leads.jsonl` | Path to JSONL store (Docker uses `/app/data/leads.jsonl`) |

Copy the example file:

```powershell
copy .env.example .env
```

Never commit real `client_secret`, `refresh_token`, or production `hmac_secret`.

---

## Run locally (Node)

```powershell
cd C:\xampp\php\www\meshad
$env:SNAP_HMAC_SECRET="test_hmac_secret"
$env:PORT="3000"
node server.js
```

You should see: `Listening on :3000/snap-leads`

---

## Run with Docker

```powershell
cd C:\xampp\php\www\meshad
# set SNAP_HMAC_SECRET in .env first
docker compose up -d --build
```

Useful commands:

```powershell
docker compose logs -f          # follow logs
docker compose ps               # status / health
docker compose down             # stop
```

- Image: `meshad-snap-webhook:latest`
- Host port: `PORT` from `.env` (default `3000`) → container `3000`
- Leads persist in Docker volume `snap_leads`

Healthcheck hits `GET /health` inside the container.

---

## Test with Postman

1. Import `Masheed-Snap-Webhook.postman_collection.json`.
2. Collection variables:
   - `webhook_url` = `http://localhost:3000/snap-leads`
   - `hmac_secret` = same value as `SNAP_HMAC_SECRET`
3. Folder **1 · Test the webhook**:
   - **Send signed test lead** → expect `200` `{"ok":true}` and a new line in `leads.jsonl`
   - Send again with a new `lead_id` → saved; same `lead_id` → logged as duplicate
   - **Send lead with BAD signature** → expect `401` from `server.js`

---

## Connect a real Snapchat form

Use folder **2 · Snap API setup** in the collection (Organization Admin account):

1. Set `client_id`, `client_secret`, `redirect_uri`, `form_id`.
2. Open **0 · Authorize link** in a browser → paste `code` into `auth_code`.
3. **1 · Get access token** (saves tokens into collection vars).
4. Set `webhook_url` to a **public HTTPS** URL ending in `/snap-leads` (ngrok, reverse proxy, etc.).
5. **2 · Connect form to webhook** → saves `integration_id` and real `hmac_secret`.
6. Put that secret into `.env` as `SNAP_HMAC_SECRET` and restart (`docker compose up -d --build` or restart Node).
7. **3 · Ask Snap to send a test lead** → confirm delivery in logs / `leads.jsonl`.
8. **5 · Delete webhook** when switching URLs, then recreate with step 2.

Official API: [Snap Lead Generation Ads](https://developers.snap.com/marketing-api/Ads-API/lead-generation-ads).

---

## `server.js` overview

| Piece | Role |
|-------|------|
| `isFromSnap()` | Verifies HMAC; rejects tampered or unsigned requests |
| `toIso()` | Normalizes `create_time` (ms number or ISO string) |
| `seen` + `saveLead()` | In-memory set + JSONL append; no duplicate `lead_id` |
| HTTP handler | Routes `/health` and `/snap-leads` only |

CRM / Masheed site push is left as a TODO inside `saveLead()`.

---

## Security notes

- Reject any request that fails signature check (`401`).
- Keep `SNAP_HMAC_SECRET` only in env / Docker secrets, not in source.
- Expose only HTTPS in production; Snap must reach a public URL.
- Body size is capped (~1 MB) before the connection is destroyed.
