# Connect Snapchat

This is the one-time setup that tells Snap to send Masheed form leads to this server. Local API tests are in [API-TESTING.md](API-TESTING.md). Those tests do not connect Snap.

Snap does not call `http://localhost:3011`. Leads start arriving only after the form is connected to a public `https://…/snap-leads` address and `SNAP_HMAC_SECRET` is the real secret from Snap.

## Two different secrets

| Name | Where it comes from | Where it goes |
|------|---------------------|---------------|
| Snap Client Secret Key | The OAuth app screen. Snap shows it once. | Postman variable `client_secret`. Not `.env`. |
| `hmacSecret` | Snap’s reply when the webhook is created. | `.env` as `SNAP_HMAC_SECRET`. |

The access token is a third value. It only lets Postman talk to Snap while you create the webhook. It expires in one hour. It is not `SNAP_HMAC_SECRET`.

`SNAP_HMAC_SECRET=test_hmac_secret` is only for the fake tests on this PC. Production must use the real `hmacSecret`.

## Values for this app

| Postman variable | Value |
|------------------|--------|
| `client_id` | `e0f22091-908e-49aa-9722-15833d7c50b5` |
| `redirect_uri` | `https://oauth.pstmn.io/v1/callback` |
| `form_id` | `99a06c88-5af6-48ce-89d8-6f46bfbe4ea4` |
| `client_secret` | The key copied from the Snap OAuth app screen |
| `webhook_url` | Public `https://…/snap-leads` when connecting the form. `http://localhost:3011/snap-leads` is only for tests on this PC. |

The OAuth app name is **LeapAI Lead Webhook**. The person who signs in must be an Organization Admin.

Do not commit `client_secret`, `auth_code`, `access_token`, or `refresh_token`.

## Steps

### 1. Create the OAuth app in Snap

On the Snap **Create OAuth App** page, set:

- App name: `LeapAI Lead Webhook`
- Redirect URI: `https://oauth.pstmn.io/v1/callback`

Copy the Client ID and the Client Secret Key before pressing **Done**. Snap does not show the key again.

### 2. Put the values in Postman

Import `Masheed-Snap-Webhook.postman_collection.json`. Fill the collection variables in the table above. `client_secret` can live in `snap.local.postman_environment.json`, which is gitignored.

### 3. Sign in in a browser

Do not press **Send** on **0 · Authorize link**. Postman only downloads the login page HTML and there is no code in it.

Open this address in Chrome or Edge:

```text
https://accounts.snapchat.com/login/oauth2/authorize?client_id=e0f22091-908e-49aa-9722-15833d7c50b5&redirect_uri=https%3A%2F%2Foauth.pstmn.io%2Fv1%2Fcallback&response_type=code&scope=snapchat-marketing-api
```

Sign in as the Organization Admin and approve. The browser opens:

```text
https://oauth.pstmn.io/v1/callback?code=PASTE_THIS_PART
```

Copy only the value after `code=` into the collection variable `auth_code`.

### 4. Get the access token once

Run **1 · Get access token**.

The request address is:

```text
POST https://accounts.snapchat.com/login/oauth2/access_token
```

Body fields: `grant_type=authorization_code`, `client_id`, `client_secret`, `code`, `redirect_uri`.

A code works one time. Sending it again returns:

```json
{ "error": "invalid_grant", "error_description": "Invalid code." }
```

That means the first exchange already succeeded. Use the saved `access_token`. Do not request another code unless the token and the refresh token are both gone.

The access token lasts one hour. **1b · Refresh access token** uses `refresh_token` to get a new one.

### 5. Give Snap a public address

`webhook_url` must be an `https` address that reaches this server’s `POST /snap-leads` on port **3011**. Snap’s servers cannot use `localhost`.

### 6. Connect the form

Run **2 · Connect form to webhook**. That calls:

```text
POST https://adsapi.snapchat.com/v1/lead_gen/integrations/public_webhook
```

Snap’s reply contains `hmacSecret` inside `webhookIntegration`. The request copies it into the collection variable `hmac_secret`. Save it when you see it. Snap returns it in that create response.

### 7. Put the secret on the server

In the server environment:

```text
SNAP_HMAC_SECRET=the hmacSecret from Snap
```

Restart the container. On this PC the Excel file is `data/leads.xlsx`.

### 8. Ask Snap for a test lead

Run **3 · Ask Snap to send a test lead**. Confirm a new row in the Excel file and this log line:

```text
Saved lead …
```

A bad or old secret makes the server answer **401**.

## Production

Do steps 5, 6, and 7 against the live `https` address. Then each new Masheed form submission is posted by Snap, checked, and saved with no extra click.

| | This PC now | Production |
|--|-------------|------------|
| `SNAP_HMAC_SECRET` | `test_hmac_secret` | `hmacSecret` from step 6 |
| `webhook_url` | `http://localhost:3011/snap-leads` | `https://your-domain/snap-leads` |
| Who sends leads | Postman folder 1 | Snap, automatically |

WhatsApp stays off until `WA_TOKEN` and `WA_PHONE_NUMBER_ID` are set. Leads are still saved.

To point the form at a different address later, run **5 · Delete webhook**, change `webhook_url`, then run step 6 again. Only one webhook is allowed per form.

Official reference: [Snap Lead Generation Ads](https://developers.snap.com/marketing-api/Ads-API/lead-generation-ads).
