#!/usr/bin/env python3
"""Build workflow.json. The rules in logic.js are pasted into the Code nodes."""
import json
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
LIB = (HERE / "logic.js").read_text().replace("if (typeof module !== 'undefined') module.exports = QA;\n", "")

SETTINGS = r"""// EDIT THESE. Demo mode uses fake sends and needs no accounts.
const settings = {
  business_name: 'Demo Plumbing',
  timezone: 'America/New_York',
  demo_mode: true,                 // set false for real Twilio texts and owner notifications

  // Live mode refuses to run until this is true.
  // First turn on Header Auth for BOTH webhooks, using two different credentials.
  webhooks_protected: false,

  // Prices are in cents. Incoming requests cannot set their own prices.
  price_book: {
    drain_cleaning: { label: 'Drain cleaning', cents: 14900 },
    faucet_repair: { label: 'Faucet repair', cents: 18000 },
    water_heater_inspection: { label: 'Water heater inspection', cents: 9900 }
  },
  tax_basis_points: 0,             // 700 = 7%. A custom total set by the owner is the final price.
  approval_hours: 48,
  reminder_hours: 12,              // one reminder to the owner
  approvers: ['owner'],
  opted_out: [],                   // numbers that replied STOP, like '+15550100101'
  send_start_hour: 8,              // customer texts only from 8 AM to 9 PM business time
  send_end_hour: 21,
  max_quotes: 500,
  retention_days: 30,

  twilio_account_sid: 'ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
  from_number: '',                 // your Twilio number, like +15550100100
  owner_webhook_url: '',           // Slack, Discord, or another URL that accepts a JSON POST
  owner_headers: {},               // optional headers for the owner webhook
  allow_test_clock: false          // leave false in production
};
function ran(name) { try { return $(name).isExecuted; } catch (e) { return false; } }
let source = 'sweep', req = {};
if (ran('Quote Intake')) { source = 'intake'; req = $('Quote Intake').first().json; }
else if (ran('Owner Actions')) { source = 'owner'; req = $('Owner Actions').first().json; }
let now = Date.now();
const q = req.query || {};
if ((settings.demo_mode || settings.allow_test_clock) && q.now && !isNaN(Date.parse(q.now))) now = Date.parse(q.now);
return [{ json: { settings, source, body: req.body === undefined ? null : req.body, now } }];
"""

PLAN = r"""
const s = $('Settings').first().json;
const c = s.settings;
const root = $getWorkflowStaticData('global');
const key = c.demo_mode ? 'quoteApprovalDemo' : 'quoteApprovalLive';
let p;
const missing = [];
if (!c.demo_mode) {
  if (c.webhooks_protected !== true) missing.push('webhooks_protected');
  if (!/^AC[A-Za-z0-9]+$/.test(c.twilio_account_sid || '') || c.twilio_account_sid === 'ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx') missing.push('twilio_account_sid');
  if (!QA.phone(c.from_number)) missing.push('from_number');
  if (!/^https?:\/\//.test(c.owner_webhook_url || '')) missing.push('owner_webhook_url');
}
if (missing.length) {
  p = { http_status: 503, result: { ok: false, error: 'not_configured', message: 'Live mode is not ready: ' + missing.join(', ') }, outbound: null };
} else {
  p = QA.run(root[key], s.source, s.body, c, s.now);
  root[key] = p.state;
}
return [{ json: { http_status: p.http_status, result: p.result, outbound: p.outbound, has_outbound: !!p.outbound,
  kind: p.outbound ? p.outbound.kind : 'none', demo_mode: c.demo_mode === true } }];
"""

DEMO = r"""
const p = $('Plan').first().json;
return [{ json: QA.demoResponse(p.outbound) }];
"""

RECORD = r"""
const s = $('Settings').first().json;
const p = $('Plan').first().json;
const root = $getWorkflowStaticData('global');
const key = s.settings.demo_mode ? 'quoteApprovalDemo' : 'quoteApprovalLive';
const r = QA.record(root[key], p, $input.first().json, s.settings, s.now);
root[key] = r.state;
return [{ json: { http_status: r.http_status, result: r.result } }];
"""

def nid():
    return str(uuid.uuid4())

def node(name, typ, ver, x, y, parameters, **extra):
    d = {"id": nid(), "name": name, "type": "n8n-nodes-base." + typ, "typeVersion": ver,
         "position": [x, y], "parameters": parameters}
    d.update(extra)
    return d

def cond(name, x, y, expr):
    return node(name, "if", 2, x, y, {"conditions": {
        "options": {"caseSensitive": True, "leftValue": "", "typeValidation": "loose"},
        "conditions": [{"id": nid(), "leftValue": expr, "rightValue": True,
                        "operator": {"type": "boolean", "operation": "true", "singleValue": True}}],
        "combinator": "and"}, "options": {}})

def code(name, x, y, js, lib=True):
    return node(name, "code", 2, x, y, {"jsCode": (LIB + "\n" if lib else "") + js})

def main():
    intake = node("Quote Intake", "webhook", 2, 0, 0, {"httpMethod": "POST", "path": "quote-intake", "responseMode": "responseNode", "options": {}}, webhookId=nid())
    owner = node("Owner Actions", "webhook", 2, 0, 200, {"httpMethod": "POST", "path": "quote-owner", "responseMode": "responseNode", "options": {}}, webhookId=nid())
    sched = node("Every 15 Minutes", "scheduleTrigger", 1.2, 0, 400, {"rule": {"interval": [{"field": "minutes", "minutesInterval": 15}]}})
    settings = code("Settings", 240, 200, SETTINGS, False)
    plan = code("Plan", 480, 200, PLAN)
    has = cond("Needs a Message?", 720, 200, "={{ $json.has_outbound === true }}")
    demo = cond("Demo Mode?", 960, 100, "={{ $json.demo_mode === true }}")
    fake = code("Demo Delivery", 1200, -100, DEMO)
    customer = cond("Customer Message?", 1200, 200, "={{ $json.kind === 'customer' }}")
    full = {"response": {"response": {"fullResponse": True, "neverError": True}}, "timeout": 15000,
            "redirect": {"redirect": {"followRedirects": False}}}
    twilio = node("Twilio: Send Approved Quote", "httpRequest", 4.2, 1440, 100, {
        "method": "POST",
        "url": "=https://api.twilio.com/2010-04-01/Accounts/{{ $('Settings').first().json.settings.twilio_account_sid }}/Messages.json",
        "authentication": "predefinedCredentialType", "nodeCredentialType": "twilioApi",
        "sendBody": True, "contentType": "form-urlencoded", "specifyBody": "keypair",
        "bodyParameters": {"parameters": [
            {"name": "To", "value": "={{ $json.outbound.To }}"},
            {"name": "From", "value": "={{ $json.outbound.From }}"},
            {"name": "Body", "value": "={{ $json.outbound.Body }}"}]},
        "options": full}, onError="continueRegularOutput", alwaysOutputData=True)
    notify = node("Notify Owner", "httpRequest", 4.2, 1440, 320, {
        "method": "POST", "url": "={{ $('Settings').first().json.settings.owner_webhook_url }}",
        "sendHeaders": True, "specifyHeaders": "json",
        "jsonHeaders": "={{ JSON.stringify($('Settings').first().json.settings.owner_headers || {}) }}",
        "sendBody": True, "specifyBody": "json",
        "jsonBody": "={{ JSON.stringify($json.outbound.payload) }}",
        "options": full}, onError="continueRegularOutput", alwaysOutputData=True)
    record = code("Record Result", 1680, 100, RECORD)
    asked = cond("Webhook Request?", 1920, 300, "={{ $('Settings').first().json.source !== 'sweep' }}")
    reply = node("Reply", "respondToWebhook", 1.1, 2160, 200, {
        "respondWith": "json", "responseBody": "={{ JSON.stringify($json.result) }}",
        "options": {"responseCode": "={{ $json.http_status }}"}})
    sticky = node("Read Me", "stickyNote", 1, -60, -480, {"height": 340, "width": 800, "content":
        "## Quote approval gate (No BS AI)\n"
        "POST /webhook/quote-intake creates a draft. Nothing goes to the customer yet.\n"
        "POST /webhook/quote-owner approves, revises, rejects, cancels, or lists quotes.\n"
        "Approval must name the exact revision. Silence expires the quote. No Wait nodes.\n\n"
        "Live setup: 1) Edit Settings. 2) Add different Header Auth credentials to both webhooks. "
        "3) Add a Twilio credential. 4) Set webhooks_protected true and demo_mode false. 5) Publish.\n\n"
        "Want it set up on your number? DM SETUP to @nobsaiHQ on X"})
    nodes = [intake, owner, sched, settings, plan, has, demo, fake, customer, twilio, notify, record, asked, reply, sticky]
    conns = {}
    def link(a, b, out=0):
        c = conns.setdefault(a["name"], {"main": []})
        while len(c["main"]) <= out:
            c["main"].append([])
        c["main"][out].append({"node": b["name"], "type": "main", "index": 0})
    for t in [intake, owner, sched]:
        link(t, settings)
    link(settings, plan); link(plan, has)
    link(has, demo, 0); link(has, asked, 1)
    link(demo, fake, 0); link(demo, customer, 1)
    link(customer, twilio, 0); link(customer, notify, 1)
    for n in [fake, twilio, notify]:
        link(n, record)
    link(record, asked); link(asked, reply, 0)
    wf = {"name": "Quote Approval Gate: no quote goes out without approval (No BS AI template)",
          "nodes": nodes, "connections": conns, "active": False,
          "settings": {"executionOrder": "v1", "timezone": "America/New_York"},
          "meta": {"templateCredsSetupCompleted": True, "builtBy": "No BS AI"}, "tags": []}
    (HERE / "workflow.json").write_text(json.dumps(wf, indent=2) + "\n")
    print(f"Wrote workflow.json with {len(nodes)} nodes")

if __name__ == "__main__":
    main()
