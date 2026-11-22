# Masheed × LeapAI — Snapchat lead webhook (v2)

Node.js service that receives Snapchat Lead Generation form submissions, verifies Snap’s HMAC signature, skips duplicate `lead_id`s, appends each lead to **Excel** (`leads.xlsx`), and sends the customer a **WhatsApp** confirmation template when they consented.

Requires **Node.js 18+** and `exceljs`, or **Docker**.

---

## Project layout

| File | Purpose |
|------|---------|
| `server.js` | Webhook HTTP server (Excel + WhatsApp) |
| `package.json` | Dependency: `exceljs` |
| `Dockerfile` | Production image (`node:20-alpine`) |
| `docker-compose.yml` | Build, run, persist Excel volume |
| `.env` / `.env.example` | Secrets and settings |
| `Masheed-Snap-Webhook.postman_collection.json` | Local simulate + Snap Marketing API setup |
| `leads.xlsx` | Created at runtime (gitignored) |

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
        │  4. Append row to leads.xlsx  →  reply {"ok":true}
        │  5. If consented + WA configured → WhatsApp template
        │  6. Write result into "WhatsApp status" column
        ▼
```

**Signature (same as Snap docs):**

```text
expected = hex( HMAC-SHA256( SNAP_HMAC_SECRET,  t + "." + rawBody ) )
```

Compare with the `signature` header (timing-safe). Headers used:

- `t` — timestamp
- `signature` — hex digest

If Snap’s real test lead uses different header names, change `SIGNATURE_HEADER` / `TIMESTAMP_HEADER` at the top of `server.js`.

### WhatsApp rules

A message is sent only when all of these are true:

1. `WA_TOKEN` and `WA_PHONE_NUMBER_ID` are set (otherwise WhatsApp stays OFF)
2. Lead `consent_1` is true → stored as Consent `Yes`
3. Phone normalizes to digits with country code (Saudi `05…` / `5…` → `966…`)

Default template: `masheed_lead_received` (language `ar`), body parameter = first name (fallback `عميلنا`).

WhatsApp runs **after** the HTTP `200`, so Snap never waits on Meta.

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
| `500` | Could not write Excel (e.g. file open in Excel on Windows) |
| `404` | Wrong path or method |

### Excel columns (`Leads` sheet)

Lead ID, Received at, Created at, First name, Last name, Phone, Interest, Consent, Campaign, Ad, Form ID, Source, WhatsApp status.

`Interest` is mapped from `custom_field_1` — change that in `addLead()` if your form uses another field.

WhatsApp status examples: `pending`, `sent: …`, `skipped: no consent`, `skipped: WhatsApp not configured`, `failed: …`.

---

## Environment variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `SNAP_HMAC_SECRET` | **yes** | — | `hmacSecret` from Snap when the webhook is created |
| `PORT` | no | `3011` | Listen port |
| `LEADS_XLSX` | no | `./leads.xlsx` | Path to Excel file (Docker: `/app/data/leads.xlsx`) |
| `WA_TOKEN` | for WA | empty | WhatsApp Cloud API permanent token |
| `WA_PHONE_NUMBER_ID` | for WA | empty | Meta business phone number ID |
| `WA_TEMPLATE` | no | `masheed_lead_received` | Approved template name |
| `WA_TEMPLATE_LANG` | no | `ar` | Template language code |
| `WA_API_VERSION` | no | `v21.0` | Graph API version |
| `WA_API_BASE` | no | `https://graph.facebook.com` | Graph API base URL |

```powershell
copy .env.example .env
```

Never commit real `client_secret`, `refresh_token`, `WA_TOKEN`, or production `hmac_secret`.

---

## Run locally (Node)

```powershell
cd C:\xampp\php\www\meshad
npm install
# set SNAP_HMAC_SECRET in .env, then either export vars or use a dotenv loader
$env:SNAP_HMAC_SECRET="test_hmac_secret"
$env:PORT="3011"
$env:LEADS_XLSX="./leads.xlsx"
npm start
```

You should see: `Listening on :3011/snap-leads  →  …/leads.xlsx`  
If WhatsApp env is empty: `WhatsApp is OFF …`

Close `leads.xlsx` in Excel before writing; an open file can cause `500 storage error`.

---

## Run with Docker

```powershell
cd C:\xampp\php\www\meshad
# set SNAP_HMAC_SECRET (and optional WA_*) in .env
docker compose up -d --build
```

Useful commands:

```powershell
docker compose logs -f
docker compose ps
docker compose down
```

- Image: `meshad-snap-webhook:latest`
- Host port: `PORT` from `.env` (default `3011`) → container `3011`
- Excel persists in Docker volume `snap_leads` as `/app/data/leads.xlsx`
- Healthcheck hits `GET /health`

---

## Test with Postman

1. Import `Masheed-Snap-Webhook.postman_collection.json`.
2. Collection variables:
   - `webhook_url` = `http://localhost:3011/snap-leads`
   - `hmac_secret` = same value as `SNAP_HMAC_SECRET`
3. Folder **1 · Test the webhook**:
   - **Send signed test lead** → expect `200` `{"ok":true}` and a new Excel row
   - Same `lead_id` again → logged as duplicate
   - **Send lead with BAD signature** → expect `401`

With WhatsApp configured and `consent_1: true`, check the **WhatsApp status** column and server logs.

---

## Connect a real Snapchat form

Use folder **2 · Snap API setup** in the collection (Organization Admin account):

1. Set `client_id`, `client_secret`, `redirect_uri`, `form_id`.
2. Open **0 · Authorize link** in a browser → paste `code` into `auth_code`.
3. **1 · Get access token** (saves tokens into collection vars).
4. Set `webhook_url` to a **public HTTPS** URL ending in `/snap-leads`.
5. **2 · Connect form to webhook** → saves `integration_id` and real `hmac_secret`.
6. Put that secret into `.env` as `SNAP_HMAC_SECRET` and restart.
7. **3 · Ask Snap to send a test lead** → confirm Excel row + optional WhatsApp.
8. **5 · Delete webhook** when switching URLs, then recreate with step 2.

Official API: [Snap Lead Generation Ads](https://developers.snap.com/marketing-api/Ads-API/lead-generation-ads).

---

## `server.js` overview

| Piece | Role |
|-------|------|
| `isFromSnap()` | Verifies HMAC; rejects tampered or unsigned requests |
| `toIso()` | Normalizes `create_time` (ms number or ISO string) |
| `toWhatsAppNumber()` | Normalizes Saudi / international phones for Cloud API |
| `addLead()` / `seen` | Excel append + de-dupe by Lead ID |
| `sendWhatsApp()` | Template message via Graph API |
| `setWhatsAppStatus()` | Updates the row’s WhatsApp status cell |
| HTTP handler | Routes `/health` and `/snap-leads`; WA after `200` |

---

## Security notes

- Reject any request that fails signature check (`401`).
- Keep `SNAP_HMAC_SECRET` and `WA_TOKEN` only in env / Docker secrets.
- Expose only HTTPS in production; Snap must reach a public URL.
- Body size is capped (~1 MB) before the connection is destroyed.
- Send WhatsApp only to consenting leads.
