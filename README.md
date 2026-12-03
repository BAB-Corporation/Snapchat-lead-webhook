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
| `Masheed-Snap-Webhook.postman_collection.json` | Local simulate + Snap Marketing API setup + direct WhatsApp connector test |
| `API-TESTING.md` | How to run and read the local API tests |
| `SNAP-SETUP.md` | How to connect the real Snapchat form |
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
        │  5. If consented + WA_TOKEN set → WhatsApp connector (send_template)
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

1. `WA_TOKEN` is set (otherwise WhatsApp stays OFF)
2. Lead `consent_1` is true → stored as Consent `Yes`
3. Phone normalizes to digits with country code (Saudi `05…` / `5…` → `966…`)

WhatsApp runs **after** the HTTP `200`, so Snap never waits on the WhatsApp connector.

### WhatsApp connector request

Messages are sent through the WhatsApp connector, not directly to Meta. For each consented lead `server.js` sends:

```http
POST https://connector-g-prod.bab.net.sa/api/send_template
Authorization: Bearer <WA_TOKEN>
Content-Type: application/json

{
  "phone": "966500000000",
  "template_name": "masheed_lead_received",
  "components": [
    { "type": "body", "parameters": [ { "type": "text", "text": "<first name>" } ] }
  ]
}
```

- `phone`: the lead's number as digits with the country code and no `+`
- `template_name`: `WA_TEMPLATE` (default `masheed_lead_received`). The template must exist on the connector account and have **one** body variable.
- Body variable `{{1}}`: the lead's first name, or `عميلنا` if it is empty
- The request times out after 15 seconds.

The result is written to the lead's **WhatsApp status** column:

| Status | When |
|--------|------|
| `sent: <id>` | Connector answered 2xx (id from `message_id`, `id` or `messages[0].id`; `ok` if none) |
| `failed: <reason>` | Connector answered non-2xx, timed out or could not be reached |
| `skipped: WhatsApp not configured` | `WA_TOKEN` is empty |
| `skipped: no consent` | `consent_1` is not true |
| `skipped: invalid phone` | Phone has fewer than 11 digits after normalizing |

A lead is never retried. To resend, call the connector yourself (Postman folder 3).

---

## Endpoints

| Method | Path | Auth | Response |
|--------|------|------|----------|
| `GET` | `/snap-leads/health` | none | `200` `{"ok":true}` |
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
| `LEADS_XLSX` | no | `./leads.xlsx` | Path to Excel file (Docker writes `./data/leads.xlsx` on this PC) |
| `WA_TOKEN` | for WA | empty | Bearer token for the WhatsApp connector |
| `WA_SEND_URL` | no | `https://connector-g-prod.bab.net.sa/api/send_template` | Connector send-template endpoint |
| `WA_TEMPLATE` | no | `masheed_lead_received` | Approved template name |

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
- Excel is saved on this PC at `data/leads.xlsx` (container path `/app/data/leads.xlsx`)
- Healthcheck hits `GET /snap-leads/health`

---

## Test the API

Full steps, expected rows, and the duplicate check are in [API-TESTING.md](API-TESTING.md).

From the repo root, with the server on port 3011 and `hmac_secret` equal to `SNAP_HMAC_SECRET`:

```powershell
postman collection run "Masheed-Snap-Webhook.postman_collection.json" -i "1 · Test the webhook (simulate Snapchat)" --no-report-events
```

That folder checks health, a consented lead, a lead with no consent, and a bad signature. A passing run is 4 requests, 7 assertions, exit code 0.

If `WA_TOKEN` is set on the server, the consented lead sends a **real WhatsApp** to the collection variable `test_phone`. Set it to your own number first, or run the server with `WA_TOKEN` empty.

**Test the WhatsApp connector alone** with folder `3 · WhatsApp connector (direct)`. It sends the same request as `server.js` to `test_phone`. Set the Current value of `wa_token` (never the Initial value) and `wa_template`, then:

```powershell
postman collection run "Masheed-Snap-Webhook.postman_collection.json" -i "3 · WhatsApp connector (direct)" --env-var "wa_token=<token>" --env-var "test_phone=9665XXXXXXXX"
```

---

## Connect a real Snapchat form

The sign-in, webhook, and production secret steps are in [SNAP-SETUP.md](SNAP-SETUP.md).

---

## `server.js` overview

| Piece | Role |
|-------|------|
| `isFromSnap()` | Verifies HMAC; rejects tampered or unsigned requests |
| `toIso()` | Normalizes `create_time` (ms number or ISO string) |
| `toWhatsAppNumber()` | Normalizes Saudi / international phones to `966…` digits for the connector |
| `addLead()` / `seen` | Excel append + de-dupe by Lead ID |
| `sendWhatsApp()` | Template message via the WhatsApp connector (`WA_SEND_URL`) |
| `setWhatsAppStatus()` | Updates the row’s WhatsApp status cell |
| HTTP handler | Routes `GET /snap-leads/health` and `POST /snap-leads`; WA after `200` |

---

## Security notes

- Reject any request that fails signature check (`401`).
- Keep `SNAP_HMAC_SECRET` and `WA_TOKEN` only in env / Docker secrets. In Postman, put `wa_token` and other secrets in Current values only.
- Expose only HTTPS in production; Snap must reach a public URL.
- Body size is capped (~1 MB) before the connection is destroyed.
- Send WhatsApp only to consenting leads.
