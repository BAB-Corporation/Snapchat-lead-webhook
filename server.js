// Masheed × LeapAI — Snapchat lead webhook → Odoo CRM (v4)
// 1. Receives each lead from the Snapchat Lead Generation form
// 2. Verifies Snap's HMAC signature
// 3. Skips duplicate lead_ids
// 4. Creates the lead in Odoo CRM (crm.lead, JSON-2 API, Odoo 19+), retrying after
//    1, 5 and 30 minutes if Odoo is down. The lead is kept on the server only until
//    Odoo has it (ODOO_PENDING_FILE).
// Results go to the log.
//
// Node.js 18+, no packages needed.

const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

// ---------- settings (from environment / .env) ----------
const PORT = process.env.PORT || 3011;
const WEBHOOK_PATH = "/snap-leads";
const HMAC_SECRET = process.env.SNAP_HMAC_SECRET;

// Header names Snap uses for the signature and timestamp — confirm with Snap's test lead.
const SIGNATURE_HEADER = "signature";
const TIMESTAMP_HEADER = "t";

// Odoo CRM (JSON-2 API). Empty ODOO_URL or ODOO_API_KEY = Odoo off
const ODOO_URL = (process.env.ODOO_URL || "").trim().replace(/\/+$/, "");
const ODOO_DB = (process.env.ODOO_DB || "").trim();          // only if the server hosts several databases
const ODOO_API_KEY = (process.env.ODOO_API_KEY || "").trim();
const odooId = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
const ODOO_SOURCE_ID = odooId(process.env.ODOO_SOURCE_ID);  // utm.source "Snapchat"
const ODOO_MEDIUM_ID = odooId(process.env.ODOO_MEDIUM_ID);  // utm.medium "Lead form"
const ODOO_TAG_ID = odooId(process.env.ODOO_TAG_ID);        // crm.tag "Snapchat"
const ODOO_TEAM_ID = odooId(process.env.ODOO_TEAM_ID);      // optional sales team
const ODOO_USER_ID = odooId(process.env.ODOO_USER_ID);      // optional salesperson
const ODOO_LEAD_TYPE = process.env.ODOO_LEAD_TYPE === "opportunity" ? "opportunity" : "lead";
const ODOO_PENDING_FILE = process.env.ODOO_PENDING_FILE || path.join(__dirname, "data", "odoo-pending.json");
const ODOO_RETRY_MINUTES = (process.env.ODOO_RETRY_MINUTES || "1,5,30")
  .split(",").map(Number).filter((n) => n > 0);
const ODOO_ENABLED = Boolean(ODOO_URL && ODOO_API_KEY);

if (!HMAC_SECRET) {
  console.error("Set SNAP_HMAC_SECRET before starting.");
  process.exit(1);
}
if (!ODOO_ENABLED) console.warn("Odoo is OFF (set ODOO_URL and ODOO_API_KEY to turn it on).");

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

// ---------- leads ----------
const MAX_SEEN = 10000;
const seen = new Set();                      // recent lead_ids, in memory (plus leads still waiting for Odoo)

function remember(id) {
  seen.add(id);
  if (seen.size > MAX_SEEN) seen.delete(seen.values().next().value);   // drop the oldest
}

// The Snap fields we use, as Snap sends them
const SNAP_FIELDS = [
  "lead_id", "create_time", "form_id", "form_name", "campaign_name", "ad_name", "ad_squad_name",
  "first_name", "last_name", "phone_number", "email", "consent_1", "consent_2",
  ...Array.from({ length: 8 }, (_, i) => `custom_field_${i + 1}`),
];
function snapFields(p) {
  const out = {};
  for (const k of SNAP_FIELDS) if (p[k] != null && p[k] !== "") out[k] = p[k];
  out.lead_id = String(p.lead_id);
  return out;
}

// Returns the lead, or null if this lead_id was already handled
function acceptLead(p) {
  const id = String(p.lead_id);
  if (seen.has(id)) return null;
  remember(id);
  return {
    lead_id: id,
    campaign: p.campaign_name || "",
    ad: p.ad_name || "",
    ad_set: p.ad_squad_name || "",
    snap: snapFields(p),
  };
}

// ---------- Odoo CRM ----------
class OdooError extends Error {
  constructor(message, retry) { super(message); this.retry = retry; }
}

// POST /json/2/<model>/<method> with named arguments; returns the parsed JSON result
async function odooCall(model, method, args) {
  const headers = { Authorization: `bearer ${ODOO_API_KEY}`, "Content-Type": "application/json" };
  if (ODOO_DB) headers["X-Odoo-Database"] = ODOO_DB;
  let res;
  try {
    res = await fetch(`${ODOO_URL}/json/2/${model}/${method}`, {
      method: "POST", headers, body: JSON.stringify(args), signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    throw new OdooError(`network: ${e.cause?.code || e.message}`, true);   // timeout, DNS, refused: retry
  }
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  if (res.ok) return data;
  if (res.status === 401) throw new OdooError("api key", false);
  const msg = (data && typeof data === "object" && (data.message || data.name)) || `HTTP ${res.status}`;
  const retry = res.status >= 500 || res.status === 408 || res.status === 429;
  throw new OdooError(`${res.status} ${String(msg).slice(0, 300)}`, retry);
}

const firstId = (r) => (Array.isArray(r) ? r[0] : r);

// UTM campaign by name: found, or created (cached)
const campaignIds = new Map();
async function odooCampaignId(name) {
  if (!name) return null;
  if (campaignIds.has(name)) return campaignIds.get(name);
  let id = firstId(await odooCall("utm.campaign", "search", { domain: [["name", "=", name]], limit: 1 }));
  if (!id) id = firstId(await odooCall("utm.campaign", "create", { vals_list: [{ title: name }] }));
  if (id) campaignIds.set(name, id);
  return id || null;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// Snap fields → crm.lead values
function odooLeadValues(p, campaignId) {
  const contact = [p.first_name, p.last_name].filter(Boolean).join(" ");
  const short = [p.first_name, p.last_name ? String(p.last_name).slice(0, 1) : ""].filter(Boolean).join(" ");
  const lines = [
    ["Form", p.form_name || p.form_id],
    ["Form id", p.form_id],
    ["Campaign", p.campaign_name],
    ["Ad set", p.ad_squad_name],
    ["Ad", p.ad_name],
    ...Array.from({ length: 8 }, (_, i) => [`Answer ${i + 1}`, p[`custom_field_${i + 1}`]]),
    ["Consent", p.consent_1],
    ["Consent 2", p.consent_2],
    ["Snap lead id", p.lead_id],
  ].filter(([, v]) => v != null && v !== "");
  const v = {
    name: `Snapchat lead - ${short || p.lead_id}`,
    type: ODOO_LEAD_TYPE,
    x_snap_lead_id: String(p.lead_id),
    description: `<p>${lines.map(([k, val]) => `${esc(k)}: ${esc(val)}`).join("<br>")}</p>`,
  };
  if (contact) v.contact_name = contact;
  if (p.phone_number) v.phone = String(p.phone_number);
  if (p.email) v.email_from = String(p.email);
  if (campaignId) v.campaign_id = campaignId;
  if (ODOO_SOURCE_ID) v.source_id = ODOO_SOURCE_ID;
  if (ODOO_MEDIUM_ID) v.medium_id = ODOO_MEDIUM_ID;
  if (ODOO_TAG_ID) v.tag_ids = [[4, ODOO_TAG_ID]];
  if (ODOO_TEAM_ID) v.team_id = ODOO_TEAM_ID;
  if (ODOO_USER_ID) v.user_id = ODOO_USER_ID;
  return v;
}

// One attempt: skip if already in Odoo, else create. Returns "duplicate" or "sent: <id>"
async function pushToOdoo(p) {
  const count = await odooCall("crm.lead", "search_count", { domain: [["x_snap_lead_id", "=", String(p.lead_id)]] });
  if (Number(count) > 0) return "duplicate";
  const campaignId = await odooCampaignId(p.campaign_name).catch((e) => {
    if (e.retry) throw e;
    console.warn(`Odoo campaign "${p.campaign_name}" not set: ${e.message}`);   // lead is still created
    return null;
  });
  const id = firstId(await odooCall("crm.lead", "create", { vals_list: [odooLeadValues(p, campaignId)] }));
  return `sent: ${id}`;
}

// Leads waiting for Odoo, kept in a file until Odoo has them (survives restarts)
const pending = new Map();                   // lead_id → { snap, attempts, status, error }
let saving = Promise.resolve();
function savePending() {
  const data = JSON.stringify([...pending.values()], null, 1);
  saving = saving.then(async () => {
    await fs.promises.mkdir(path.dirname(ODOO_PENDING_FILE), { recursive: true });
    const tmp = ODOO_PENDING_FILE + ".tmp";
    await fs.promises.writeFile(tmp, data, { mode: 0o600 });
    await fs.promises.rename(tmp, ODOO_PENDING_FILE);
  }).catch((e) => console.error("Could not save the Odoo queue:", e.message));
  return saving;
}

function loadPending() {
  let list;
  try { list = JSON.parse(fs.readFileSync(ODOO_PENDING_FILE, "utf8")); } catch (e) {
    if (e.code !== "ENOENT") console.error("Could not read the Odoo queue:", e.message);
    return;
  }
  for (const job of Array.isArray(list) ? list : []) {
    if (!job?.snap?.lead_id) continue;
    const id = String(job.snap.lead_id);
    pending.set(id, { snap: job.snap, attempts: 0, status: "pending" });   // fresh retries after a restart
    remember(id);
  }
}

async function runOdoo(id) {
  const job = pending.get(id);
  if (!job) return;
  let status;
  try {
    status = await pushToOdoo(job.snap);
  } catch (e) {
    if (e.retry && job.attempts < ODOO_RETRY_MINUTES.length) {
      const minutes = ODOO_RETRY_MINUTES[job.attempts++];
      Object.assign(job, { status: "pending", error: e.message });
      savePending();
      console.warn(`Odoo for ${id}: pending (${e.message}), retry in ${minutes} min`);
      setTimeout(() => runOdoo(id), minutes * 60000);
      return;
    }
    Object.assign(job, { status: "failed", error: e.message });   // kept: retried on the next restart
    savePending();
    console.error(`Odoo for ${id}: failed: ${e.message}`);
    return;
  }
  pending.delete(id);
  savePending();
  console.log(`Odoo for ${id}: ${status}`);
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
    if (lead && ODOO_ENABLED) {
      pending.set(lead.lead_id, { snap: lead.snap, attempts: 0, status: "pending" });
      await savePending();                   // saved before Snap gets its 200
    }
    res.writeHead(200, { "Content-Type": "application/json" }).end('{"ok":true}');

    if (!lead) { console.log(`Duplicate lead ${payload.lead_id}`); return; }
    console.log(`Received lead ${lead.lead_id} (${lead.campaign || "no campaign"} / ${lead.ad_set || lead.ad || "no ad"})`);

    // Odoo after replying, so Snap never waits on it
    if (ODOO_ENABLED) runOdoo(lead.lead_id);
  });
});

if (ODOO_ENABLED) {
  loadPending();
  [...pending.keys()].forEach((id, i) => setTimeout(() => runOdoo(id), 2000 + i * 500));
  if (pending.size) console.log(`Odoo queue: ${pending.size} lead(s) to send`);
}

server.listen(PORT, () => {
  console.log(`Listening on :${PORT}${WEBHOOK_PATH}${ODOO_ENABLED ? `  →  Odoo ${ODOO_URL}` : ""}`);
});
