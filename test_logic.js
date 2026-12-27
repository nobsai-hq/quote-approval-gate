const assert = require('assert');
const QA = require('./logic.js');
const fs = require('fs');
const path = require('path');

const T = Date.parse('2026-12-28T15:00:00Z'); // Monday 10 AM ET
const H = QA.HOUR;
let pass = 0, failCount = 0;
function test(name, fn) {
  try { fn(); pass++; console.log('ok   ' + name); }
  catch (e) { failCount++; console.log('FAIL ' + name + '\n' + e.stack); }
}
function env(over = {}) {
  const e = { state: QA.empty(), now: T, c: Object.assign({ demo_mode: false }, over), sent: [], notices: [] };
  e.call = (source, body, response) => {
    const p = QA.run(e.state, source, body, e.c, e.now);
    e.state = p.state;
    if (!p.outbound) return { status: p.http_status, ...p.result, outbound: null };
    const r = response || QA.demoResponse(p.outbound);
    if (p.outbound.kind === 'customer') e.sent.push(p.outbound); else e.notices.push(p.outbound);
    const rec = QA.record(e.state, p, r, e.c, e.now);
    e.state = rec.state;
    return { status: rec.http_status, ...rec.result, outbound: p.outbound };
  };
  e.submit = (id = 'Q1', extra = {}) => e.call('intake', Object.assign({
    quote_id: id, customer_name: 'Maria Lopez', phone: '5550100101', sms_ok: true,
    items: [{ service: 'drain_cleaning', quantity: 1 }]
  }, extra));
  e.owner = (action, extra = {}, response) => {
    const q = e.state.quotes[extra.quote_id || 'Q1'];
    return e.call('owner', Object.assign({ action, quote_id: 'Q1', revision: q ? q.revision : 1, approver: 'owner' }, extra), response);
  };
  e.sweep = () => e.call('sweep', null);
  e.q = (id = 'Q1') => e.state.quotes[id];
  return e;
}

test('draft uses the price book and only notifies the owner', () => {
  const e = env(); const r = e.submit();
  assert.equal(r.status, 201); assert.equal(e.q().status, 'pending');
  assert.equal(e.q().price.total_cents, 14900);
  assert.equal(e.sent.length, 0); assert.equal(e.notices.length, 1);
});
test('quantities and tax are calculated in cents', () => {
  const e = env({ tax_basis_points: 700 });
  e.submit('Q1', { items: [{ service: 'drain_cleaning', quantity: 2 }, { service: 'faucet_repair' }] });
  assert.equal(e.q().price.subtotal_cents, 47800);
  assert.equal(e.q().price.tax_cents, 3346);
  assert.equal(e.q().price.total_cents, 51146);
});
test('intake cannot set a price or approve', () => {
  const e = env();
  e.submit('Q1', { custom_total_cents: 1, total_cents: 1, status: 'sent' });
  assert.equal(e.q().price.total_cents, 14900); assert.equal(e.q().status, 'pending');
  assert.equal(e.call('intake', { action: 'approve', quote_id: 'Q1', revision: 1, approver: 'owner' }).status, 403);
  assert.equal(e.sent.length, 0);
});
test('duplicate intake returns the same quote without another notice', () => {
  const e = env(); e.submit(); const r = e.submit();
  assert.equal(r.duplicate, true); assert.equal(e.notices.length, 1);
});
test('same id with different details is a conflict', () => {
  const e = env(); e.submit();
  assert.equal(e.submit('Q1', { customer_name: 'Other' }).status, 409);
  assert.equal(e.q().customer_name, 'Maria Lopez');
});
test('approval sends the reviewed message once', () => {
  const e = env(); e.submit(); const m = e.q().message;
  assert.equal(e.owner('approve').status, 200);
  assert.equal(e.sent[0].Body, m); assert.equal(e.sent[0].To, '+15550100101');
  assert.equal(e.q().status, 'sent');
  assert.equal(e.owner('approve').status, 409);
  assert.equal(e.owner('revise').status, 409);
  assert.equal(e.sent.length, 1);
});
test('revision blocks approval of the old revision', () => {
  const e = env(); e.submit();
  e.owner('revise', { custom_total_cents: 22500, customer_note: 'Includes parts.' });
  assert.equal(e.q().revision, 2);
  const r = e.owner('approve', { revision: 1 });
  assert.equal(r.error, 'stale_revision'); assert.equal(e.sent.length, 0);
  e.owner('approve', { revision: 2 });
  assert.equal(e.sent.length, 1); assert(e.sent[0].Body.includes('$225.00'));
});
test('unknown service waits for a manual price', () => {
  const e = env(); e.submit('Q1', { items: [{ service: 'custom_job' }] });
  assert.equal(e.q().status, 'needs_price');
  assert.equal(e.owner('approve').status, 409);
  e.owner('revise', { custom_total_cents: 30000 });
  assert.equal(e.owner('approve').status, 200);
});
test('price book change blocks approval until revised', () => {
  const e = env({ price_book: JSON.parse(JSON.stringify(QA.DEFAULTS.price_book)) });
  e.submit(); e.c.price_book.drain_cleaning.cents = 15900;
  assert.equal(e.owner('approve').error, 'price_changed');
  e.owner('revise'); assert.equal(e.q().price.total_cents, 15900);
  assert.equal(e.owner('approve').status, 200);
});
test('business name change blocks sending a different message', () => {
  const e = env(); e.submit(); e.c.business_name = 'New Name';
  assert.equal(e.owner('approve').error, 'message_changed');
});
test('one reminder, then expiry, and late approval is refused', () => {
  const e = env(); e.submit();
  e.now = T + 11 * H; e.sweep(); assert.equal(e.notices.length, 1);
  e.now = T + 12 * H; e.sweep(); e.sweep(); assert.equal(e.notices.length, 2);
  e.now = T + 48 * H;
  assert.equal(e.owner('approve').status, 409);
  assert.equal(e.q().status, 'expired');
  e.sweep(); e.sweep();
  assert.equal(e.notices.filter(n => n.payload.notices.some(x => x.event === 'expired')).length, 1);
  assert.equal(e.sent.length, 0);
});
test('expired quote can be revised into a new approval', () => {
  const e = env(); e.submit(); e.now = T + 72 * H; e.sweep();
  e.owner('revise'); assert.equal(e.q().revision, 2);
  assert.equal(e.owner('approve').status, 200);
});
test('reject and cancel stop sending', () => {
  for (const a of ['reject', 'cancel']) {
    const e = env(); e.submit(); e.owner(a, { reason: 'Customer called' });
    assert.equal(e.owner('approve').status, 409);
    e.now = T + 72 * H; e.sweep(); assert.equal(e.sent.length, 0);
  }
});
test('unknown approver and missing revision are refused', () => {
  const e = env(); e.submit();
  assert.equal(e.owner('approve', { approver: 'someone' }).status, 403);
  assert.equal(e.owner('approve', { revision: undefined }).status, 400);
  assert.equal(e.owner('approve', { revision: '1' }).status, 400);
  assert.equal(e.sent.length, 0);
});
test('no consent and opt-out block sending', () => {
  const e = env(); e.submit('Q1', { sms_ok: false });
  assert.equal(e.owner('approve').error, 'no_consent');
  e.owner('revise', { sms_ok: true });
  e.c.opted_out = ['+15550100101'];
  assert.equal(e.owner('approve').error, 'opted_out');
  assert.equal(e.sent.length, 0);
});
test('quiet hours follow business time across daylight saving', () => {
  const e = env(); e.now = Date.parse('2027-03-13T12:30:00Z'); // 7:30 AM EST
  e.submit(); assert.equal(e.owner('approve').error, 'quiet_hours');
  e.now = Date.parse('2027-03-14T12:30:00Z'); // 8:30 AM EDT
  assert.equal(e.owner('approve').status, 200);
  const f = env(); f.now = Date.parse('2026-12-29T02:00:00Z'); // 9 PM ET
  f.submit(); assert.equal(f.owner('approve').error, 'quiet_hours');
});
test('provider rejection is recorded and needs a new revision', () => {
  const e = env(); e.submit();
  const r = e.owner('approve', {}, { statusCode: 400, body: { code: 21211 } });
  assert.equal(r.status, 502); assert.equal(e.q().status, 'send_failed');
  assert.equal(e.owner('approve').status, 409);
  e.sweep(); assert(e.notices.some(n => n.text.includes('rejected by the text provider')));
});
test('timeout, 500, 408, and missing sid need review and never resend', () => {
  for (const response of [{}, { statusCode: 500 }, { statusCode: 408 }, { statusCode: 201, body: {} }]) {
    const e = env(); e.submit(); e.owner('approve', {}, response);
    assert.equal(e.q().status, 'needs_review');
    assert.equal(e.owner('approve').status, 409);
    assert.equal(e.owner('revise').status, 409);
    e.now = T + 100 * H; e.sweep();
    assert.equal(e.sent.length, 1);
  }
});
test('owner resolves an unknown result after checking', () => {
  const e = env(); e.submit(); e.owner('approve', {}, {});
  assert.equal(e.owner('resolve', { outcome: 'maybe' }).status, 400);
  e.owner('resolve', { outcome: 'not_sent' });
  assert.equal(e.q().status, 'send_failed');
  e.owner('revise'); e.owner('approve');
  assert.equal(e.q().status, 'sent');
});
test('interrupted send becomes needs_review', () => {
  const e = env(); e.submit();
  const p = QA.run(e.state, 'owner', { action: 'approve', quote_id: 'Q1', revision: 1, approver: 'owner' }, e.c, e.now);
  e.state = p.state;
  e.now += 10 * QA.MIN; e.sweep();
  assert.equal(e.q().status, 'needs_review'); assert.equal(e.sent.length, 0);
});
test('failed owner notice retries on later sweeps, three attempts total', () => {
  const e = env();
  const p = QA.run(e.state, 'intake', { quote_id: 'Q1', customer_name: 'Maria', phone: '5550100101', sms_ok: true, items: [{ service: 'drain_cleaning' }] }, e.c, e.now);
  e.state = QA.record(p.state, p, { statusCode: 503 }, e.c, e.now).state;
  assert.equal(e.state.notices.length, 1);
  e.call('sweep', null, { statusCode: 503 });
  e.call('sweep', null, { statusCode: 503 });
  assert.equal(e.state.notices.length, 0);
  assert(e.q().history.some(h => h.event === 'owner_notice_failed'));
  assert.equal(e.q().status, 'pending');
});
test('invalid inputs are refused without changing saved quotes', () => {
  const e = env(); e.submit();
  const bad = [
    null, [], {}, { quote_id: '__proto__' },
    { quote_id: 'Q2', customer_name: 'A', phone: 'abc', items: [{ service: 'drain_cleaning' }] },
    { quote_id: 'Q2', customer_name: 'A', phone: '5550100101', items: [] },
    { quote_id: 'Q2', customer_name: 'A', phone: '5550100101', items: [{ service: 'drain_cleaning', quantity: -1 }] },
    { quote_id: 'Q2', customer_name: 'A', phone: '5550100101', sms_ok: 'yes', items: [{ service: 'drain_cleaning' }] }
  ];
  for (const b of bad) assert.equal(e.call('intake', b).status, 400, JSON.stringify(b));
  assert.equal(e.owner('revise', { customer_name: 'Changed', custom_total_cents: -5 }).status, 400);
  assert.equal(e.q().customer_name, 'Maria Lopez'); assert.equal(e.q().revision, 1);
  assert.equal(Object.keys(e.state.quotes).length, 1);
});
test('reset only works in demo mode', () => {
  const e = env(); e.submit();
  assert.equal(e.call('owner', { action: 'reset' }).status, 403);
  e.c.demo_mode = true;
  assert.equal(e.call('owner', { action: 'reset' }).status, 200);
  assert.equal(Object.keys(e.state.quotes).length, 0);
});
test('storage limit and retention keep unresolved quotes', () => {
  const e = env({ max_quotes: 2 });
  e.submit('Q1'); e.submit('Q2');
  assert.equal(e.submit('Q3').status, 507);
  e.owner('approve', {}, {});
  e.now = T + 31 * 24 * H; e.sweep(); e.now = T + 62 * 24 * H; e.sweep();
  assert(e.q('Q1')); assert(!e.q('Q2'));
});
test('list and get', () => {
  const e = env(); e.submit('Q1'); e.submit('Q2'); e.owner('reject');
  assert.equal(e.call('owner', { action: 'list', status: 'pending' }).count, 1);
  assert.equal(e.owner('get').quote.status, 'rejected');
});
test('randomized run: every customer message matches an approved revision and is sent once', () => {
  let seed = 9;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  const e = env({ send_start_hour: 0, send_end_hour: 24 });
  const approved = new Map();
  for (let i = 0; i < 5000; i++) {
    const id = 'Q' + Math.floor(rnd() * 20);
    const q = e.q(id);
    const a = Math.floor(rnd() * 8);
    if (!q) { e.submit(id); continue; }
    const before = JSON.parse(JSON.stringify(q));
    const count = e.sent.length;
    let r;
    if (a === 0) r = e.submit(id);
    else if (a === 1) r = e.owner('revise', { quote_id: id });
    else if (a === 2 || a === 3) {
      const x = rnd();
      const response = x < .1 ? {} : x < .2 ? { statusCode: 400 } : undefined;
      r = e.owner('approve', { quote_id: id, revision: rnd() < .2 ? q.revision - 1 : q.revision }, response);
    } else if (a === 4) r = e.owner(rnd() < .5 ? 'reject' : 'cancel', { quote_id: id });
    else if (a === 5) r = e.owner('resolve', { quote_id: id, outcome: rnd() < .5 ? 'sent' : 'not_sent' });
    else { e.now += Math.floor(rnd() * 3) * H; r = e.sweep(); }
    if (e.sent.length > count) {
      const s = e.sent[e.sent.length - 1];
      assert.equal(before.status, 'pending');
      assert(e.now < Date.parse(before.expires_at));
      assert.equal(s.Body, before.message);
      const k = s.quote_id + ':' + s.revision + ':' + e.state.quotes[id].created_at;
      assert(!approved.has(k)); approved.set(k, true);
    }
  }
  assert(approved.size > 0);
});
test('workflow.json is core nodes only and embeds the same rules', () => {
  const w = JSON.parse(fs.readFileSync(path.join(__dirname, 'workflow.json'), 'utf8'));
  const allowed = ['webhook', 'scheduleTrigger', 'code', 'if', 'httpRequest', 'respondToWebhook', 'stickyNote'].map(x => 'n8n-nodes-base.' + x);
  const names = new Set(w.nodes.map(n => n.name));
  for (const n of w.nodes) assert(allowed.includes(n.type), n.type);
  for (const [from, c] of Object.entries(w.connections)) {
    assert(names.has(from));
    for (const out of c.main) for (const l of out) assert(names.has(l.node));
  }
  const lib = fs.readFileSync(path.join(__dirname, 'logic.js'), 'utf8').replace("if (typeof module !== 'undefined') module.exports = QA;\n", "");
  for (const name of ['Plan', 'Demo Delivery', 'Record Result']) {
    assert(w.nodes.find(n => n.name === name).parameters.jsCode.startsWith(lib));
  }
});
console.log(pass + ' passed, ' + failCount + ' failed');
process.exit(failCount ? 1 : 0);
