// Masheed × LeapAI — Snapchat lead webhook (v2)
// 1. Receives each lead from the Snapchat Lead Generation form
// 2. Verifies Snap's HMAC signature
// 3. Skips duplicate lead_ids
// 4. Adds the lead as a row in an Excel file (leads.xlsx)
// 5. Sends the customer a WhatsApp confirmation (approved template, only if they consented)
// 6. Sends the sales team a WhatsApp alert for every new lead (name, phone, interest, ad set)
//    and writes both results in the row's "WhatsApp status" column
//
// Node.js 18+ and one package:  npm install exceljs

const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const ExcelJS = require("exceljs");

// ---------- settings (from environment / .env) ----------
const PORT = process.env.PORT || 3011;
const WEBHOOK_PATH = "/snap-leads";
const HMAC_SECRET = process.env.SNAP_HMAC_SECRET;
const LEADS_XLSX = process.env.LEADS_XLSX || path.join(__dirname, "leads.xlsx");

// Header names Snap uses for the signature and timestamp — confirm with Snap's test lead.
const SIGNATURE_HEADER = "signature";
const TIMESTAMP_HEADER = "t";

// WhatsApp sending connector
const WA_TOKEN = process.env.WA_TOKEN;                         // connector Bearer token
const WA_SEND_URL = process.env.WA_SEND_URL || "https://connector-g-prod.bab.net.sa/api/send_template";
const WA_TEMPLATE = process.env.WA_TEMPLATE || "masheed_lead_received";
const WA_ENABLED = Boolean(WA_TOKEN);

// Sales team alert: comma-separated numbers, e.g. 9665XXXXXXXX,9665YYYYYYYY
const WA_TEAM_TEMPLATE = process.env.WA_TEAM_TEMPLATE || "masheed_new_lead";
const TEAM_NUMBERS_RAW = process.env.WA_TEAM_NUMBERS || "";

if (!HMAC_SECRET) {
  console.error("Set SNAP_HMAC_SECRET before starting.");
  process.exit(1);
}
if (!WA_ENABLED) console.warn("WhatsApp is OFF (set WA_TOKEN to turn it on).");

// Ensure the Excel directory exists (needed when LEADS_XLSX is under a Docker volume)
fs.mkdirSync(path.dirname(LEADS_XLSX), { recursive: true });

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

function toIso(createTime) {
  if (createTime == null) return new Date().toISOString();
  const n = Number(createTime);
  return Number.isFinite(n) ? new Date(n).toISOString() : new Date(createTime).toISOString();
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

// ---------- Excel storage ----------
const COLUMNS = [
  { header: "Lead ID", key: "lead_id", width: 24 },
  { header: "Received at", key: "received_at", width: 22 },
  { header: "Created at", key: "created_at", width: 22 },
  { header: "First name", key: "first_name", width: 16 },
  { header: "Last name", key: "last_name", width: 16 },
  { header: "Phone", key: "phone", width: 18 },
  { header: "Interest", key: "interest", width: 16 },
  { header: "Consent", key: "consent", width: 10 },
  { header: "Campaign", key: "campaign", width: 28 },
  { header: "Ad", key: "ad", width: 24 },
  { header: "Form ID", key: "form_id", width: 22 },
  { header: "Source", key: "source", width: 18 },
  { header: "WhatsApp status", key: "wa_status", width: 30 },
  { header: "Ad set", key: "ad_set", width: 32 },   // added at the end so older files keep their columns
];

let queue = Promise.resolve();               // one Excel write at a time
const runExclusive = (fn) => (queue = queue.then(fn, fn));

async function openWorkbook() {
  const wb = new ExcelJS.Workbook();
  if (fs.existsSync(LEADS_XLSX)) {
    await wb.xlsx.readFile(LEADS_XLSX);
  }
  let ws = wb.getWorksheet("Leads");
  if (!ws) {
    ws = wb.addWorksheet("Leads", { views: [{ state: "frozen", ySplit: 1 }] });
    ws.columns = COLUMNS;
    ws.getRow(1).font = { bold: true };
  } else {
    ws.columns = COLUMNS; // re-attach keys after reading
  }
  return { wb, ws };
}

async function saveWorkbook(wb) {
  const tmp = LEADS_XLSX + ".tmp";
  await wb.xlsx.writeFile(tmp);
  fs.renameSync(tmp, LEADS_XLSX);            // fails if the file is open in Excel on Windows
}

const seen = new Set();
async function loadSeen() {
  if (!fs.existsSync(LEADS_XLSX)) return;
  const { ws } = await openWorkbook();
  ws.eachRow((row, n) => { if (n > 1) seen.add(String(row.getCell(1).value)); });
}

function addLead(p) {
  return runExclusive(async () => {
    const id = String(p.lead_id);
    if (seen.has(id)) return null;
    const lead = {
      lead_id: id,
      received_at: new Date().toISOString(),
      created_at: toIso(p.create_time),
      first_name: p.first_name || "",
      last_name: p.last_name || "",
      phone: p.phone_number || "",
      interest: p.custom_field_1 || "",
      consent: p.consent_1 === true || p.consent_1 === "true" ? "Yes" : "No",
      campaign: p.campaign_name || "",
      ad: p.ad_name || "",
      ad_set: p.ad_squad_name || "",
      form_id: p.form_id || "",
      source: "snapchat_lead_ad",
      wa_status: "pending",
    };
    const { wb, ws } = await openWorkbook();
    ws.addRow(lead);
    await saveWorkbook(wb);
    seen.add(id);
    return lead;
  });
}

function setWhatsAppStatus(leadId, status) {
  return runExclusive(async () => {
    const { wb, ws } = await openWorkbook();
    ws.eachRow((row, n) => {
      if (n > 1 && String(row.getCell(1).value) === leadId) row.getCell("wa_status").value = status;
    });
    await saveWorkbook(wb);
  });
}

// ---------- WhatsApp ----------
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
      components: [{ type: "body", parameters: [{ type: "text", text: lead.first_name || "عميلنا" }] }],
    }),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = data?.message || data?.error?.message || data?.error || res.status;
    return `failed: ${typeof err === "string" ? err : JSON.stringify(err)}`;
  }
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
          components: [{ type: "body", parameters }],
        }),
        signal: AbortSignal.timeout(15000),
      });
      results.push(`${to.slice(-4)}:${res.ok ? "sent" : "failed " + res.status}`);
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
    let lead;
    try {
      lead = await addLead(payload);
    } catch (e) {
      console.error("Could not write Excel file (is it open in Excel?):", e.message);
      res.writeHead(500).end("storage error");   // Snap can retry
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" }).end('{"ok":true}');

    if (!lead) { console.log(`Duplicate lead ${payload.lead_id}`); return; }
    console.log(`Saved lead ${lead.lead_id} (${lead.campaign || "no campaign"} / ${lead.ad_set || lead.ad || "no ad"})`);

    // WhatsApp after replying, so Snap never waits on it
    const customer = await sendWhatsApp(lead).catch((e) => `failed: ${e.message}`);
    const team = await sendTeamAlert(lead).catch((e) => `failed: ${e.message}`);
    const status = `customer ${customer} | team ${team}`;
    console.log(`WhatsApp for ${lead.lead_id}: ${status}`);
    await setWhatsAppStatus(lead.lead_id, status).catch((e) => console.error("Status update failed:", e.message));
  });
});

loadSeen().then(() => server.listen(PORT, () => {
  console.log(`Listening on :${PORT}${WEBHOOK_PATH}  →  ${LEADS_XLSX}`);
}));
