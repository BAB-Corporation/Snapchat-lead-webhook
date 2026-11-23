# API testing

How to test the local Snapchat lead webhook on port **3011**. The saved checks live in folder **1 · Test the webhook (simulate Snapchat)** of `Masheed-Snap-Webhook.postman_collection.json`.

Folder **2 · Snap API setup** talks to Snapchat’s real Marketing API. It needs a live Organization Admin account and is not part of this local suite.

## What you are proving

| Check | Pass looks like |
|-------|-----------------|
| Server is up | `GET /snap-leads/health` → `200` `{"ok":true}` |
| Signed lead, consent yes | `POST /snap-leads` → `200` `{"ok":true}` and one new Excel row |
| Signed lead, consent no | `200` `{"ok":true}` and one new Excel row; no WhatsApp send once WhatsApp is configured |
| Bad signature | `401` and no new row |
| Same `lead_id` again | `200` `{"ok":true}`, log line `Duplicate lead …`, still one row |

`GET http://localhost:3011/` is **404**. The root path is not an endpoint.

## Before you run

1. `SNAP_HMAC_SECRET` in `.env` must equal the collection variable `hmac_secret`. The checked-in test value is `test_hmac_secret`.
2. Start the server so host port **3011** reaches the app:

```powershell
cd C:\xampp\php\www\meshad
docker compose up -d --build
```

Or, without Docker:

```powershell
$env:SNAP_HMAC_SECRET="test_hmac_secret"
$env:PORT="3011"
$env:LEADS_XLSX="./leads.xlsx"
npm start
```

3. Collection variables used by folder 1:

| Variable | Local value |
|----------|-------------|
| `health_url` | `http://localhost:3011/snap-leads/health` |
| `webhook_url` | `http://localhost:3011/snap-leads` |
| `hmac_secret` | same as `SNAP_HMAC_SECRET` |

Leave `WA_TOKEN` and `WA_PHONE_NUMBER_ID` empty unless you intend to send a real WhatsApp template.

## Run the suite

Postman CLI, from the repo root. This runs only the local folder:

```powershell
postman collection run "Masheed-Snap-Webhook.postman_collection.json" -i "1 · Test the webhook (simulate Snapchat)" --no-report-events
```

A good run prints **4 requests, 7 assertions, 0 failed**, and exits **0**.

| Request | Assertions |
|---------|------------|
| GET Health | status `200`; body `ok` is `true` |
| Send signed test lead (consent Yes) | status 2xx; body contains `ok` |
| Send signed test lead (consent No) | status 2xx; body contains `ok` |
| Send lead with BAD signature | status `401` |

In the Postman app, import the same collection and run that folder. Each signed request builds a new `lead_id` (`test-yes-<timestamp>` or `test-no-<timestamp>`), signs the raw JSON, and sends headers `t` and `signature`.

## Signature

The pre-request script and `server.js` use the same rule:

```text
signature = hex( HMAC-SHA256( hmac_secret, t + "." + rawBody ) )
```

`rawBody` is the exact JSON string on the wire, not a re-serialized object. Headers:

| Header | Value |
|--------|-------|
| `Content-Type` | `application/json` |
| `t` | timestamp string used inside the HMAC |
| `signature` | lowercase hex digest |

A wrong secret, a changed body, or a missing header is `401` with body `invalid signature`.

Consent-yes body the collection sends (the `lead_id` and `create_time` change every run):

```json
{
  "lead_id": "test-yes-<timestamp>",
  "create_time": "<ISO time>",
  "form_id": "MASHEED_FORM_ID",
  "form_name": "Masheed - Register interest",
  "ad_account_id": "TEST_AD_ACCOUNT",
  "campaign_id": "TEST_CAMPAIGN",
  "campaign_name": "Masheed Snapchat Leads (test)",
  "ad_id": "TEST_AD",
  "ad_name": "Masheed ad (test)",
  "ad_squad_id": "TEST_SQUAD",
  "ad_squad_name": "Riyadh (test)",
  "first_name": "Test",
  "last_name": "Customer",
  "phone_number": "+966500000000",
  "custom_field_1": "Buying",
  "consent_1": true
}
```

The consent-no request is the same shape with `lead_id` prefix `test-no-`, `first_name` `NoConsent`, `phone_number` `+966500000002`, and `consent_1` `false`.

## Excel and WhatsApp

Docker writes `data/leads.xlsx` in this project folder (`/app/data/leads.xlsx` inside the container). A local `npm start` writes `./leads.xlsx`. Close the file in Excel before a run; an open file makes the server return `500`.

Columns on the `Leads` sheet: Lead ID, Received at, Created at, First name, Last name, Phone, Interest, Consent, Campaign, Ad, Form ID, Source, WhatsApp status.

`Interest` comes from `custom_field_1`. `consent_1: true` is stored as `Yes`.

WhatsApp status is written after the `200`:

| Server env | Consent | WhatsApp status |
|------------|---------|-----------------|
| `WA_TOKEN` or `WA_PHONE_NUMBER_ID` empty | either | `skipped: WhatsApp not configured` |
| both set | `No` | `skipped: no consent` |
| both set, phone cannot be normalized | `Yes` | `skipped: invalid phone` |
| both set, Graph API accepts the template | `Yes` | `sent:<message id>` |
| both set, Graph API rejects the template | `Yes` | `failed:<message or status>` |

With the checked-in `.env.example`, both consent rows are `skipped: WhatsApp not configured`. Confirm in the container log:

```powershell
docker logs --tail 30 meshad-snap-webhook
```

You should see `Saved lead test-yes-…` and `Saved lead test-no-…`, then a WhatsApp line for each.

## Duplicate `lead_id`

The collection generates a new id on every send, so the suite does not assert the duplicate path. To check it, send one signed body, then send that **same raw body** again with a new valid `t` and `signature`.

Expected:

- both responses are `200` `{"ok":true}`
- the log contains `Duplicate lead <lead_id>`
- the sheet still has one row for that id

## Other status codes

| Code | When |
|------|------|
| `200` | Signature valid. New leads are saved. Duplicates are acknowledged and not written again. |
| `400` | Signature valid, body is not JSON |
| `401` | Missing or wrong `t` / `signature` |
| `404` | Any path other than `GET /snap-leads/health` or `POST /snap-leads` |
| `500` | Excel write failed |

## Last local run

Folder 1 against `http://localhost:3011` on 22 Nov 2026: 4 requests, 7 assertions, 0 failed, exit code 0. Health returned `{"ok":true}`. Both signed leads returned `{"ok":true}`. The bad signature returned `401`. WhatsApp was off, so saved rows were `skipped: WhatsApp not configured`. A later repeat of one consent-yes `lead_id` logged `Duplicate lead` and left a single Excel row.
