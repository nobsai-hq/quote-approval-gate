#!/usr/bin/env python3
"""Create a live-mode test copy pointed at local fake APIs. All credentials are fake."""
import json
from pathlib import Path

here = Path(__file__).resolve().parent
wf = json.loads((here.parent / "workflow.json").read_text())
tw = {"id": "qaTwilioTest0001", "name": "Twilio (fake, test only)"}
intake = {"id": "qaIntakeTest0001", "name": "Intake (fake, test only)"}
owner = {"id": "qaOwnerTest00001", "name": "Owner (fake, test only)"}

for n in wf["nodes"]:
    if n["name"] == "Every 15 Minutes":
        n["name"] = "Sweep Test"
        n["type"] = "n8n-nodes-base.webhook"
        n["typeVersion"] = 2
        n["parameters"] = {"httpMethod": "POST", "path": "quote-sweep-test", "responseMode": "responseNode", "options": {}}
        n["webhookId"] = "7b0f6c1e-3c1a-4d55-9a51-6f2f8f0c9a01"
    if n["name"] in ("Quote Intake", "Owner Actions"):
        n["parameters"]["authentication"] = "headerAuth"
        n["credentials"] = {"httpHeaderAuth": intake if n["name"] == "Quote Intake" else owner}
    if n["name"] == "Twilio: Send Approved Quote":
        n["parameters"]["url"] = n["parameters"]["url"].replace("https://api.twilio.com", "http://127.0.0.1:7791")
        n["parameters"]["options"]["timeout"] = 1500
        n["credentials"] = {"twilioApi": tw}
    if n["name"] == "Settings":
        js = n["parameters"]["jsCode"]
        changes = [
            ("demo_mode: true,", "demo_mode: false,"),
            ("webhooks_protected: false,", "webhooks_protected: true,"),
            ("twilio_account_sid: 'ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',", "twilio_account_sid: 'ACtest0000000000000000000000000000',"),
            ("from_number: '',", "from_number: '+15550100100',"),
            ("owner_webhook_url: '',", "owner_webhook_url: 'http://127.0.0.1:7791/owner',"),
            ("owner_headers: {},", "owner_headers: { 'X-Owner-Test': 'fake-owner-hook' },"),
            ("opted_out: [],", "opted_out: ['+15550100199'],"),
            ("allow_test_clock: false", "allow_test_clock: true"),
        ("let now = Date.now();", "if (ran('Sweep Test')) req = $('Sweep Test').first().json; let now = Date.now();"),
        ]
        for a, b in changes:
            assert a in js, a
            js = js.replace(a, b)
        n["parameters"]["jsCode"] = js

wf["connections"]["Sweep Test"] = wf["connections"].pop("Every 15 Minutes")
# The test sweep needs a response. Only the test copy treats it as a webhook response.
for n in wf["nodes"]:
    if n["name"] == "Webhook Request?":
        n["parameters"]["conditions"]["conditions"][0]["leftValue"] = "={{ true }}"
wf["id"] = "qaGateTest000001"
wf["name"] = "Quote Approval Gate (local test copy)"
(here / "workflow-test.json").write_text(json.dumps([wf], indent=2))
creds = [
    {"id": tw["id"], "name": tw["name"], "type": "twilioApi",
     "data": {"authType": "authToken", "accountSid": "ACtest0000000000000000000000000000", "authToken": "test-token"}},
    {"id": intake["id"], "name": intake["name"], "type": "httpHeaderAuth", "data": {"name": "X-Quote-Key", "value": "fake-intake"}},
    {"id": owner["id"], "name": owner["name"], "type": "httpHeaderAuth", "data": {"name": "X-Quote-Key", "value": "fake-owner"}},
]
(here / "cred-test.json").write_text(json.dumps(creds, indent=2))
print("wrote local test copy")
