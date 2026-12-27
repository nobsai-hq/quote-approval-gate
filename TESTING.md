# How to test this template

## 1. Logic tests

```bash
node test_logic.js
```

27 tests cover pricing, duplicates, revisions, expiry, consent, quiet hours, provider failures, and the workflow file. One of them runs 5,000 random actions and checks that every customer message matches an approved, unexpired revision and is sent only once.

## 2. End to end on a local n8n

Use a fresh n8n data folder.

```bash
node test/fake-api.js &
python3 test/make_test_copy.py
n8n import:credentials --input=test/cred-test.json
n8n import:workflow --input=test/workflow-test.json
n8n publish:workflow --id=qaGateTest000001
n8n start
N8N=http://localhost:5678 node test/n8n_e2e.js
```

The default test address is `http://localhost:5791`. The test copy uses live mode with a fake Twilio API and a fake owner webhook on `127.0.0.1:7791`, fake credentials, and Header Auth on both webhooks. It replaces the 15 minute Schedule Trigger with a test webhook so the sweep can run on demand, and it turns on the test clock.

After restarting n8n with the same data folder and the same fake API still running:

```bash
RESTART=1 N8N=http://localhost:5678 node test/n8n_e2e.js
```

To test the untouched `workflow.json`, import and publish it on a fresh n8n, then run:

```bash
DEMO=1 N8N=http://localhost:5678 node test/n8n_e2e.js
```

## 3. Demo page

```bash
npm i --no-save puppeteer-core
node test/page_test.js
node test/page_test.js https://quote-approval-gate.nobsai.com
```

## Results

Sunday Dec 27, 2026, America/New_York. Local self-hosted n8n 2.48.6 on Linux with SQLite.

- Logic tests: 27 passed, 0 failed.
- Live-mode test copy: 33 passed, 0 failed.
- Restart: 2 passed, 0 failed.
- Untouched `workflow.json` in demo mode: 8 passed, 0 failed.
- Demo page: 21 passed, 0 failed on the local copy and on both live URLs.

Cloudflare injects its analytics script into the nobsai.com page. The page's Content Security Policy blocks that script, and the test reports the blocked attempt as a note.

## Not tested

- Live Twilio, real phones, live Slack or Discord, GoHighLevel, or another CRM.
- n8n Cloud, queue mode, and n8n versions other than 2.48.6.
- A hard crash during a send.
- The 15 minute Schedule Trigger firing on its own. The sweep logic ran through the test webhook.
