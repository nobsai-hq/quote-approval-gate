// End-to-end checks against a local n8n. Use a fresh n8n data folder.
// DEMO=1 tests the untouched demo workflow. RESTART=1 checks persistence after a restart.
const N8N = process.env.N8N || 'http://localhost:5791';
const H = 3600000;
const T = Date.parse('2026-12-28T15:00:00Z');
let pass = 0, fail = 0;
function ok(c, name, extra) {
  if (c) { pass++; console.log('ok   ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra !== undefined ? ' ' + JSON.stringify(extra).slice(0, 700) : '')); }
}
async function call(kind, body, hours = 0, key) {
  const paths = { intake: 'quote-intake', owner: 'quote-owner', sweep: 'quote-sweep-test' };
  const headers = { 'content-type': 'application/json' };
  if (!process.env.DEMO) {
    const k = key !== undefined ? key : kind === 'intake' ? 'fake-intake' : 'fake-owner';
    if (k) headers['X-Quote-Key'] = k;
  }
  const now = new Date(T + hours * H).toISOString();
  const r = await fetch(N8N + '/webhook/' + paths[kind] + '?now=' + encodeURIComponent(now), {
    method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(30000)
  });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch (e) { json = { text }; }
  return { status: r.status, ...json };
}
const draft = (id, extra = {}) => Object.assign({
  quote_id: id, customer_name: 'Maria Lopez', phone: '+15550100101', sms_ok: true,
  items: [{ service: 'drain_cleaning', quantity: 1 }]
}, extra);
const act = (action, id = 'Q1', extra = {}, hours = 0) =>
  call('owner', Object.assign({ action, quote_id: id, revision: 1, approver: 'owner' }, extra), hours);
const fake = async () => (await fetch('http://127.0.0.1:7791/state')).json();
const control = async body => fetch('http://127.0.0.1:7791/control', { method: 'POST', body: JSON.stringify(body) });

(async () => {
  if (process.env.RESTART) {
    const q = await act('get');
    ok(q.quote && q.quote.status === 'sent', 'sent quote survived restart', q);
    const before = (await fake()).sms.length;
    const again = await act('approve');
    ok(again.status === 409 && (await fake()).sms.length === before, 'no resend after restart', again);
  } else if (process.env.DEMO) {
    await call('owner', { action: 'reset' });
    let r = await call('intake', draft('Q1'));
    ok(r.status === 201 && r.quote.status === 'pending' && r.owner_notified === true, 'demo draft created', r);
    r = await call('intake', draft('Q1'));
    ok(r.status === 200 && r.duplicate === true, 'demo duplicate ignored', r);
    r = await act('revise', 'Q1', { custom_total_cents: 20000 });
    ok(r.status === 200 && r.quote.revision === 2, 'demo revision', r);
    r = await act('approve');
    ok(r.status === 409 && r.error === 'stale_revision', 'demo stale approval refused', r);
    r = await act('approve', 'Q1', { revision: 2 });
    ok(r.status === 200 && r.quote.status === 'sent' && r.quote.provider_id.startsWith('SM_demo_'), 'demo approval sends fake text', r);
    r = await act('approve', 'Q1', { revision: 2 });
    ok(r.status === 409, 'demo second approval refused', r);
    r = await call('intake', { quote_id: 'bad' });
    ok(r.status === 400, 'demo invalid input returns 400', r);
    r = await call('owner', { action: 'list' });
    ok(r.status === 200 && r.count === 1, 'demo list', r);
  } else {
    let r = await call('intake', draft('Q1'), 0, '');
    ok([401, 403].includes(r.status), 'intake without key refused', r);
    r = await call('owner', { action: 'list' }, 0, 'fake-intake');
    ok([401, 403].includes(r.status), 'intake key cannot open owner webhook', r);

    r = await call('intake', draft('Q1'));
    let f = await fake();
    ok(r.status === 201 && r.quote.status === 'pending' && r.owner_notified, 'draft created and owner notified', r);
    ok(f.sms.length === 0 && f.owner.length === 1, 'no customer text before approval', f);
    r = await call('intake', draft('Q1'));
    ok(r.status === 200 && r.duplicate && (await fake()).owner.length === 1, 'duplicate intake ignored', r);
    r = await call('intake', draft('Q1', { customer_name: 'Someone Else' }));
    ok(r.status === 409, 'conflicting intake refused', r);
    r = await call('intake', { action: 'approve', quote_id: 'Q1' });
    ok(r.status === 403, 'intake cannot approve', r);
    r = await call('intake', draft('BAD', { phone: 'nope' }));
    ok(r.status === 400, 'invalid phone returns 400', r);

    r = await act('revise', 'Q1', { items: [{ service: 'drain_cleaning', quantity: 2 }] });
    ok(r.status === 200 && r.quote.revision === 2 && r.quote.price.total_cents === 29800, 'revision recalculates price', r);
    r = await act('approve');
    ok(r.status === 409 && r.error === 'stale_revision' && (await fake()).sms.length === 0, 'stale approval sends nothing', r);
    r = await act('approve', 'Q1', { revision: 2, approver: 'stranger' });
    ok(r.status === 403, 'unknown approver refused', r);
    r = await act('approve', 'Q1', { revision: 2 }, 12);
    ok(r.status === 409 && r.error === 'quiet_hours', 'quiet hours hold approval', r);
    r = await act('approve', 'Q1', { revision: 2 }, 1);
    f = await fake();
    ok(r.status === 200 && r.quote.status === 'sent' && f.sms.length === 1, 'approved quote sent to fake Twilio', r);
    ok(f.sms[0] && f.sms[0].To === '+15550100101' && f.sms[0].From === '+15550100100' && f.sms[0].Body.includes('$298.00'), 'Twilio form has the right numbers and price', f.sms[0]);
    r = await act('approve', 'Q1', { revision: 2 }, 1);
    ok(r.status === 409 && (await fake()).sms.length === 1, 'second approval sends nothing', r);

    r = await call('intake', draft('CUSTOM', { items: [{ service: 'custom_job' }] }));
    ok(r.quote && r.quote.status === 'needs_price', 'unknown service needs a price', r);
    r = await act('approve', 'CUSTOM');
    ok(r.status === 409, 'unpriced quote cannot be approved', r);
    r = await act('revise', 'CUSTOM', { custom_total_cents: 45000 });
    ok(r.status === 200 && r.quote.status === 'pending', 'owner sets custom price', r);
    r = await act('reject', 'CUSTOM', { revision: 2, reason: 'Not now' });
    ok(r.status === 200 && r.quote.status === 'rejected', 'owner rejects', r);

    await call('intake', draft('NOCONSENT', { sms_ok: false }));
    r = await act('approve', 'NOCONSENT');
    ok(r.error === 'no_consent', 'missing consent blocks send', r);
    await call('intake', draft('OPTOUT', { phone: '+15550100199' }));
    r = await act('approve', 'OPTOUT');
    ok(r.error === 'opted_out', 'opt-out blocks send', r);

    await call('intake', draft('REJECTED', { phone: '+15550100140' }));
    r = await act('approve', 'REJECTED');
    ok(r.status === 502 && r.quote && r.quote.status === 'send_failed', 'Twilio 400 recorded as failed', r);
    await call('intake', draft('SERVER', { phone: '+15550100150' }));
    r = await act('approve', 'SERVER');
    ok(r.status === 502 && r.quote && r.quote.status === 'needs_review', 'Twilio 500 needs review', r);
    await call('intake', draft('TIMEOUT', { phone: '+15550100160' }));
    r = await act('approve', 'TIMEOUT');
    ok(r.status === 502 && r.quote && r.quote.status === 'needs_review', 'Twilio timeout needs review', r);
    const count = (await fake()).sms.length;
    r = await act('approve', 'TIMEOUT');
    ok(r.status === 409 && (await fake()).sms.length === count, 'unknown result is not resent', r);
    r = await act('resolve', 'TIMEOUT', { outcome: 'sent', provider_id: 'SMchecked' });
    ok(r.status === 200 && r.quote.status === 'sent', 'owner resolves unknown result', r);

    await control({ ownerStatus: 503 });
    r = await call('intake', draft('NOTICE'));
    ok(r.status === 201 && r.owner_notified === false && r.quote.status === 'pending', 'owner notice failure keeps the draft', r);
    await control({ ownerStatus: 200 });
    r = await call('sweep', {});
    f = await fake();
    ok(r.status === 200 && r.owner_notified === true && f.owner[f.owner.length - 1].body.text.includes('NOTICE'), 'sweep retries owner notice', r);

    await call('sweep', {}, 12);
    r = await act('get', 'NOTICE', {}, 12);
    ok(r.quote && r.quote.reminded === true, 'sweep sends reminder', r);
    const before = (await fake()).owner.length;
    await call('sweep', {}, 13);
    ok((await fake()).owner.length === before, 'reminder is not repeated');
    await call('sweep', {}, 48);
    r = await act('approve', 'NOTICE', {}, 48);
    const got = await act('get', 'NOTICE', {}, 48);
    ok(r.status === 409 && got.quote.status === 'expired', 'expired quote cannot be approved', r);
    f = await fake();
    ok(f.sms.length === count, 'expiry and rejection sent no extra texts');
    ok(f.badAuth === 0, 'all outgoing requests had correct credentials', f.badAuth);
  }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
