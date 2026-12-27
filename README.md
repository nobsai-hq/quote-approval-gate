# Quote approval gate for n8n

A free n8n workflow that drafts a price quote for a local service business and texts it to the customer only after a person approves that exact version.

- Browser demo (collects no data): https://quote-approval-gate.nobsai.com (also https://quote-approval-gate.news-ce2.workers.dev)
- 15 nodes, all core n8n nodes. No AI model and no Wait nodes.
- Demo mode works right after import with fake sends.

## The problem

From the n8n community forum, Dec 16, 2026:

> What is the cleanest way to implement the human-approval hold: a Wait node with a resume URL, or a separate workflow triggered from a Slack/email button?

Source: https://community.n8n.io/t/quote-enquiry-workflow-form-to-sheet-calendar-check-and-a-human-approved-reply/337180

A quote can sit for a day or two while the owner checks the job. In that time the price can change, the customer can call and cancel, or nobody looks at it. This workflow saves each quote as a record, so every decision reads the current state.

## How it works

1. **Intake** (`POST /webhook/quote-intake`): your website form, CRM, or phone agent sends a request. The workflow looks up prices in the price book, saves a draft, and notifies the owner. The intake webhook cannot approve anything or set a price.
2. **Owner decision** (`POST /webhook/quote-owner`): the owner approves, revises, rejects, or cancels. Each decision must include the revision number the owner reviewed.
3. **Send**: an approval sends the saved message through Twilio. A second approval is refused.
4. **Sweep**: every 15 minutes, the workflow reminds the owner once (after 12 hours by default) and expires quotes nobody approved (after 48 hours by default). Expired quotes are never sent.

Other rules:

- A service that is not in the price book puts the quote in `needs_price`. The owner sets a custom total.
- If the price book changes after a draft was made, approval is refused until the owner revises and reviews it.
- Repeating the same intake request returns the existing quote. Reusing its id with different details is refused.
- No text goes out without `sms_ok: true`, to a number in `opted_out`, or outside 8 AM to 9 PM business time.
- If Twilio rejects the text (4xx), the quote becomes `send_failed`. If the result is unknown (timeout, 5xx), it becomes `needs_review` and is never resent automatically.
- Failed owner notifications are retried by later sweeps, up to 3 attempts in total. The quote itself is kept.

## Setup

1. Download `workflow.json`. In n8n, choose **Workflows**, then **Import from File**.
2. Publish (activate) the workflow to try demo mode. Use the production webhook URLs. n8n saves workflow static data only for production runs.
3. To go live, edit the **Settings** node: business name, timezone, price book, tax, approval times, Twilio account SID, from number, and owner webhook URL.
4. On **Quote Intake** and **Owner Actions**, set **Authentication** to **Header Auth**. Use two different credentials so a form that can create drafts cannot approve them.
5. On **Twilio: Send Approved Quote**, add your Twilio credential.
6. In **Settings**, set `webhooks_protected` to `true` and `demo_mode` to `false`, then publish again.

The `webhooks_protected` setting is only a checklist flag. It does not turn on authentication by itself. Live mode refuses to run while it is false.

The owner webhook receives JSON with `text` (Slack), `content` (Discord), and a `notices` list. You can connect it to GoHighLevel, email, or another tool that accepts a webhook. Add authentication through the HTTP node's credentials, or use `owner_headers`.

Demo and live quotes are stored separately.

## Requests

Create a draft:

```bash
curl -X POST http://localhost:5678/webhook/quote-intake \
  -H 'content-type: application/json' \
  -d '{"quote_id":"Q-100","customer_name":"Maria Lopez","phone":"+15550100101","sms_ok":true,"items":[{"service":"drain_cleaning","quantity":1}]}'
```

Approve it:

```bash
curl -X POST http://localhost:5678/webhook/quote-owner \
  -H 'content-type: application/json' \
  -d '{"action":"approve","quote_id":"Q-100","revision":1,"approver":"owner"}'
```

Owner actions, all sent to `/webhook/quote-owner`:

| action | Fields besides `quote_id`, `revision`, `approver` | What it does |
|---|---|---|
| `approve` | none | Sends the current revision once |
| `revise` | optional `items`, `custom_total_cents`, `customer_name`, `phone`, `sms_ok`, `customer_note` | Creates a new revision and restarts the approval time |
| `reject` | optional `reason` | Closes the quote without sending |
| `cancel` | optional `reason` | Closes the quote without sending |
| `resolve` | `outcome`: `sent` or `not_sent`, optional `provider_id` | Settles a `needs_review` quote after you check Twilio |
| `get` | only `quote_id` | Shows one quote and its history |
| `list` | optional `status` | Lists quotes |
| `reset` | none | Clears demo quotes. Refused in live mode |

`custom_total_cents` is the final price the customer sees. If a revision leaves it out, the workflow prices the items from the current price book. A `send_failed` quote must be revised before it can be approved again.

In demo mode, add `?now=2026-12-30T15:00:00Z` to a request to fake the clock, and add `"demo_outcome": "rejected"` or `"timeout"` to an approval to fake a failure.

## Limits

- Quotes are kept in n8n workflow static data, up to 500 by default. Closed quotes are removed 30 days after their last change. Quotes that need review are kept.
- Use one n8n instance and send requests one at a time. Two executions that overlap can read the same state. For several workers or high volume, move the records to a database with conditional updates.
- n8n saves static data when an execution ends. If n8n crashes during a send, that execution's changes can be lost. Check Twilio before approving again after a crash.
- The `approver` name is checked against a list, but anyone holding the owner webhook credential can send that name. The credential is what protects approvals.
- `sent` means Twilio accepted the message. It does not confirm delivery.
- Keep `opted_out` in sync with your STOP replies. Twilio also blocks messages to numbers that replied STOP to Twilio.
- Execution logs in n8n contain customer names and phone numbers. Set retention to fit your privacy needs.

## Testing

See [TESTING.md](TESTING.md). Run `node test_logic.js` with no installs. Edit `logic.js` or `build_workflow.py`, then run `python3 build_workflow.py` to rebuild `workflow.json`.

## License

MIT. By No BS AI, https://nobsai.com

Want it set up on your number? DM SETUP to @nobsaiHQ on X
