// Masheed × LeapAI — Snapchat lead webhook (v2)
// 1. Receives each lead from the Snapchat Lead Generation form
// 2. Verifies Snap's HMAC signature
// 3. Skips duplicate lead_ids
// 4. Sends the customer a WhatsApp confirmation (approved template, only if they consented)
// 5. Sends the sales team a WhatsApp alert for every new lead (name, phone, interest, ad set)
//    and writes both results to the log
//
// Leads are NOT stored: the team alert is the only copy besides Snapchat's own.
// Node.js 18+, no packages needed.

const http = require("http");
const crypto = require("crypto");

// ---------- settings (from environment / .env) ----------
const PORT = process.env.PORT || 3011;
const WEBHOOK_PATH = "/snap-leads";
const HMAC_SECRET = process.env.SNAP_HMAC_SECRET;

// Header names Snap uses for the signature and timestamp — confirm with Snap's test lead.
const SIGNATURE_HEADER = "signature";
const TIMESTAMP_HEADER = "t";

// WhatsApp sending connector
const WA_TOKEN = process.env.WA_TOKEN;                         // connector Bearer token
const WA_SEND_URL = process.env.WA_SEND_URL || "https://connector-g-prod.bab.net.sa/api/send_template";
const WA_TEMPLATE = process.env.WA_TEMPLATE || "mashed_10";   // fixed text, no variables
const WA_LANGUAGE = process.env.WA_LANGUAGE || "ar";           // required by the connector
const WA_ENABLED = Boolean(WA_TOKEN);

// Sales team alert: comma-separated numbers, e.g. 9665XXXXXXXX,9665YYYYYYYY
const WA_TEAM_TEMPLATE = process.env.WA_TEAM_TEMPLATE || "masheed_new_lead";
const TEAM_NUMBERS_RAW = process.env.WA_TEAM_NUMBERS || "";

if (!HMAC_SECRET) {
  console.error("Set SNAP_HMAC_SECRET before starting.");
  process.exit(1);
}
if (!WA_ENABLED) console.warn("WhatsApp is OFF (set WA_TOKEN to turn it on).");

// ---------- signature check ----------
function isFromSnap(rawBody, headers) {
  const signature = String(headers[SIGNATURE_HEADER] || "");
  const timestamp = String(headers[TIMESTAMP_HEADER] || "");
  if (!signature || !timestamp) return false;
  const expected = crypto.createHmac("sha256", HMAC_SECRET)
    .update(`${timestamp}.${rawBody}`, "utf8").digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature.trim().toLowerCase(), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Saudi numbers to WhatsApp format: digits only, country code, no "+" (e.g. 9665XXXXXXXX)
function toWhatsAppNumber(phone) {
  let d = String(phone || "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("05") && d.length === 10) d = "966" + d.slice(1);
  if (d.startsWith("5") && d.length === 9) d = "966" + d;
  return d.length >= 11 ? d : "";
}

const TEAM_NUMBERS = TEAM_NUMBERS_RAW.split(",").map((s) => toWhatsAppNumber(s.trim())).filter(Boolean);
if (WA_ENABLED && TEAM_NUMBERS.length === 0) console.warn("Team WhatsApp alerts are OFF (set WA_TEAM_NUMBERS).");

// ---------- leads ----------
const MAX_SEEN = 10000;
const seen = new Set();                      // recent lead_ids, in memory: cleared on restart

// Returns the lead, or null if this lead_id was already handled
function acceptLead(p) {
  const id = String(p.lead_id);
  if (seen.has(id)) return null;
  seen.add(id);
  if (seen.size > MAX_SEEN) seen.delete(seen.values().next().value);   // drop the oldest
  return {
    lead_id: id,
    first_name: p.first_name || "",
    last_name: p.last_name || "",
    phone: p.phone_number || "",
    interest: p.custom_field_1 || "",
    consent: p.consent_1 === true || p.consent_1 === "true" ? "Yes" : "No",
    campaign: p.campaign_name || "",
    ad: p.ad_name || "",
    ad_set: p.ad_squad_name || "",
  };
}

// ---------- WhatsApp ----------
// Readable reason from the connector ({errorMsg}) or from Meta ({error: {message, error_data}})
function waError(res, data) {
  const err = data?.error?.error_data?.details || data?.error?.message || data?.errorMsg || data?.message || data?.error;
  if (!err) return String(res.status);
  return `${res.status} ${typeof err === "string" ? err : JSON.stringify(err)}`;
}

async function sendWhatsApp(lead) {
  if (!WA_ENABLED) return "skipped: WhatsApp not configured";
  if (lead.consent !== "Yes") return "skipped: no consent";
  const to = toWhatsAppNumber(lead.phone);
  if (!to) return "skipped: invalid phone";

  const res = await fetch(WA_SEND_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${WA_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      phone: to,
      template_name: WA_TEMPLATE,
      language: WA_LANGUAGE,
      components: [],   // must match the template: mashed_10 has no variables
    }),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return `failed: ${waError(res, data)}`;
  return `sent: ${data?.message_id || data?.id || data?.messages?.[0]?.id || "ok"}`;
}

// Sales team alert. The template must be approved with exactly 4 body variables:
// {{1}} customer name, {{2}} phone, {{3}} interest, {{4}} ad set (or ad)
async function sendTeamAlert(lead) {
  if (!WA_ENABLED) return "skipped: WhatsApp not configured";
  if (TEAM_NUMBERS.length === 0) return "skipped: no team numbers";

  const name = `${lead.first_name} ${lead.last_name}`.trim() || "-";
  const parameters = [name, lead.phone || "-", lead.interest || "-", lead.ad_set || lead.ad || "-"]
    .map((text) => ({ type: "text", text: String(text).slice(0, 200) }));

  const results = [];
  for (const to of TEAM_NUMBERS) {
    try {
      const res = await fetch(WA_SEND_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${WA_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          phone: to,
          template_name: WA_TEAM_TEMPLATE,
          language: WA_LANGUAGE,
          components: [{ type: "body", parameters }],
        }),
        signal: AbortSignal.timeout(15000),
      });
      const data = await res.json().catch(() => ({}));
      results.push(`${to.slice(-4)}:${res.ok ? "sent" : "failed " + waError(res, data)}`);
    } catch (e) {
      results.push(`${to.slice(-4)}:failed ${e.message}`);
    }
  }
  return results.join(" ");
}

// Normalize path: drop query string and trailing slash (nginx may redirect /snap-leads → /snap-leads/)
function requestPath(url) {
  const pathOnly = String(url || "/").split("?")[0];
  if (pathOnly.length > 1 && pathOnly.endsWith("/")) return pathOnly.slice(0, -1);
  return pathOnly;
}

// ---------- HTTP server ----------
const server = http.createServer((req, res) => {
  const pathname = requestPath(req.url);

  if (req.method === "GET" && pathname === `${WEBHOOK_PATH}/health`) {
    res.writeHead(200, { "Content-Type": "application/json" }).end('{"ok":true}');
    return;
  }
  if (req.method !== "POST" || pathname !== WEBHOOK_PATH) {
    res.writeHead(404).end();
    return;
  }
  let raw = "";
  req.setEncoding("utf8");
  req.on("data", (c) => { raw += c; if (raw.length > 1e6) req.destroy(); });
  req.on("end", async () => {
    if (!isFromSnap(raw, req.headers)) {
      console.warn("Rejected: bad or missing signature. Headers:", Object.keys(req.headers));
      res.writeHead(401).end("invalid signature");
      return;
    }
    let payload;
    try { payload = JSON.parse(raw); } catch {
      res.writeHead(400).end("bad json");
      return;
    }
    if (!payload || payload.lead_id == null) {
      res.writeHead(400).end("missing lead_id");
      return;
    }
    const lead = acceptLead(payload);
    res.writeHead(200, { "Content-Type": "application/json" }).end('{"ok":true}');

    if (!lead) { console.log(`Duplicate lead ${payload.lead_id}`); return; }
    console.log(`Received lead ${lead.lead_id} (${lead.campaign || "no campaign"} / ${lead.ad_set || lead.ad || "no ad"})`);

    // WhatsApp after replying, so Snap never waits on it
    const customer = await sendWhatsApp(lead).catch((e) => `failed: ${e.message}`);
    const team = await sendTeamAlert(lead).catch((e) => `failed: ${e.message}`);
    const status = `customer ${customer} | team ${team}`;
    console.log(`WhatsApp for ${lead.lead_id}: ${status}`);
  });
});

server.listen(PORT, () => {
  console.log(`Listening on :${PORT}${WEBHOOK_PATH}`);
});
