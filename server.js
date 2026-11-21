// Masheed × LeapAI — Snapchat lead webhook
// Receives each lead from a Snapchat Lead Generation form, verifies Snap's
// HMAC signature, de-duplicates by lead_id, and saves the lead.
//
// Run:  SNAP_HMAC_SECRET=xxxx PORT=3000 node server.js
// Needs Node.js 18+ (no extra packages).

const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const WEBHOOK_PATH = "/snap-leads";
const HEALTH_PATH = "/health";
const HMAC_SECRET = process.env.SNAP_HMAC_SECRET; // the hmacSecret returned when you created the webhook
const LEADS_FILE = process.env.LEADS_FILE || path.join(__dirname, "leads.jsonl");

// Header names Snap uses for the signature and timestamp.
// Check them against the first test request (log shown below) and adjust if needed.
const SIGNATURE_HEADER = "signature";
const TIMESTAMP_HEADER = "t";

if (!HMAC_SECRET) {
  console.error("Set SNAP_HMAC_SECRET before starting.");
  process.exit(1);
}

// ---- signature check: HMAC-SHA256( t + "." + rawBody ) must equal the Signature header
function isFromSnap(rawBody, headers) {
  const signature = String(headers[SIGNATURE_HEADER] || "");
  const timestamp = String(headers[TIMESTAMP_HEADER] || "");
  if (!signature || !timestamp) return false;

  const expected = crypto
    .createHmac("sha256", HMAC_SECRET)
    .update(`${timestamp}.${rawBody}`, "utf8")
    .digest("hex");

  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature.trim().toLowerCase(), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---- create_time can arrive as milliseconds or as an ISO date string
function toIso(createTime) {
  if (createTime == null) return new Date().toISOString();
  const n = Number(createTime);
  return Number.isFinite(n) ? new Date(n).toISOString() : new Date(createTime).toISOString();
}

// ---- simple storage: one JSON line per lead, skip duplicates
const seen = new Set();
if (fs.existsSync(LEADS_FILE)) {
  for (const line of fs.readFileSync(LEADS_FILE, "utf8").split("\n")) {
    try { seen.add(JSON.parse(line).lead_id); } catch {}
  }
}

function saveLead(p) {
  if (seen.has(p.lead_id)) return false;
  const lead = {
    lead_id: p.lead_id,
    received_at: new Date().toISOString(),
    created_at: toIso(p.create_time),
    first_name: p.first_name || "",
    last_name: p.last_name || "",
    phone: p.phone_number || "",
    interest: p.custom_field_1 || "",   // map to whichever custom field holds "interest"
    consent: p.consent_1 ?? null,
    source: "snapchat_lead_ad",
    campaign: p.campaign_name || "",
    ad: p.ad_name || "",
    form_id: p.form_id,
  };
  fs.appendFileSync(LEADS_FILE, JSON.stringify(lead) + "\n");
  seen.add(lead.lead_id);
  // TODO: also push the lead to the Masheed website / CRM here.
  return true;
}

// Ensure the leads directory exists (needed when LEADS_FILE is under a Docker volume)
fs.mkdirSync(path.dirname(LEADS_FILE), { recursive: true });

// ---- server
http.createServer((req, res) => {
  if (req.method === "GET" && req.url === HEALTH_PATH) {
    res.writeHead(200, { "Content-Type": "application/json" }).end('{"ok":true}');
    return;
  }
  if (req.method !== "POST" || req.url !== WEBHOOK_PATH) {
    res.writeHead(404).end();
    return;
  }
  let raw = "";
  req.setEncoding("utf8");
  req.on("data", (chunk) => { raw += chunk; if (raw.length > 1e6) req.destroy(); });
  req.on("end", () => {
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
    const isNew = saveLead(payload);
    console.log(`${isNew ? "Saved" : "Duplicate"} lead ${payload.lead_id} (${payload.campaign_name || "no campaign"})`);
    res.writeHead(200, { "Content-Type": "application/json" }).end('{"ok":true}');
  });
}).listen(PORT, () => console.log(`Listening on :${PORT}${WEBHOOK_PATH}`));
