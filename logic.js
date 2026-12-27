// Quote approval gate rules (No BS AI). MIT license.
// Shared by the n8n Code nodes, the tests, and the browser demo.
// Nothing goes to a customer unless an allowed person approves the exact current revision.
const QA = (() => {
  const MIN = 60000, HOUR = 3600000;
  const DEFAULTS = {
    business_name: 'Demo Plumbing',
    timezone: 'America/New_York',
    demo_mode: true,
    price_book: {
      drain_cleaning: { label: 'Drain cleaning', cents: 14900 },
      faucet_repair: { label: 'Faucet repair', cents: 18000 },
      water_heater_inspection: { label: 'Water heater inspection', cents: 9900 }
    },
    tax_basis_points: 0,
    approval_hours: 48,
    reminder_hours: 12,
    approvers: ['owner'],
    opted_out: [],
    send_start_hour: 8,
    send_end_hour: 21,
    max_quotes: 500,
    retention_days: 30
  };
  const clone = x => JSON.parse(JSON.stringify(x));
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
  const iso = ms => new Date(ms).toISOString();
  const money = c => '$' + (c / 100).toFixed(2);

  function cfg(s) { return Object.assign({}, DEFAULTS, s || {}); }
  function empty() { return { quotes: {}, notices: [] }; }

  function phone(v) {
    if (typeof v !== 'string') return null;
    const t = v.trim();
    if (!/^[+()0-9 .-]+$/.test(t)) return null;
    const d = t.replace(/\D/g, '');
    if (t.startsWith('+')) return /^[1-9][0-9]{7,14}$/.test(d) ? '+' + d : null;
    if (d.length === 10) return '+1' + d;
    if (d.length === 11 && d[0] === '1') return '+' + d;
    return null;
  }
  function clean(v, max, required) {
    if (v === undefined || v === null) v = '';
    if (typeof v !== 'string') throw new Err(400, 'Text fields must be strings.');
    const t = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    if ((required && !t) || t.length > max) throw new Err(400, 'Missing or too long text field (max ' + max + ' characters).');
    return t;
  }
  class Err extends Error {
    constructor(status, message, code) { super(message); this.status = status; this.code = code || 'invalid'; }
  }
  function fail(status, message, code) { throw new Err(status, message, code); }
  function validId(v) {
    return typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v) && !['__proto__', 'constructor', 'prototype'].includes(v);
  }
  function items(v) {
    if (!Array.isArray(v) || v.length < 1 || v.length > 20) fail(400, 'items must contain 1 to 20 services.');
    return v.map(i => {
      if (!isObj(i) || !validId(i.service)) fail(400, 'Each item needs a service key.');
      const quantity = i.quantity === undefined ? 1 : i.quantity;
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) fail(400, 'quantity must be a whole number from 1 to 100.');
      return { service: i.service, quantity };
    });
  }
  function price(list, custom, c) {
    if (!Number.isInteger(c.tax_basis_points) || c.tax_basis_points < 0 || c.tax_basis_points > 10000)
      fail(500, 'tax_basis_points setting is invalid.', 'bad_settings');
    const missing = [];
    const lines = list.map(i => {
      const p = own(c.price_book, i.service) ? c.price_book[i.service] : null;
      if (!p) { missing.push(i.service); return { service: i.service, label: i.service, quantity: i.quantity, unit_cents: null, line_cents: null }; }
      if (!Number.isInteger(p.cents) || p.cents < 0 || p.cents > 10000000) fail(500, 'Price book has an invalid price for ' + i.service + '.', 'bad_settings');
      return { service: i.service, label: String(p.label || i.service), quantity: i.quantity, unit_cents: p.cents, line_cents: p.cents * i.quantity };
    });
    if (custom !== null && custom !== undefined) {
      if (!Number.isInteger(custom) || custom < 1 || custom > 100000000) fail(400, 'custom_total_cents must be a positive whole number of cents.');
      return { lines, missing: [], custom: true, subtotal_cents: custom, tax_cents: 0, total_cents: custom };
    }
    if (missing.length) return { lines, missing, custom: false, subtotal_cents: null, tax_cents: null, total_cents: null };
    const subtotal = lines.reduce((a, l) => a + l.line_cents, 0);
    const tax = Math.round(subtotal * c.tax_basis_points / 10000);
    return { lines, missing, custom: false, subtotal_cents: subtotal, tax_cents: tax, total_cents: subtotal + tax };
  }
  function message(q, c) {
    const first = q.customer_name.split(' ')[0];
    const desc = q.price.lines.map(l => l.label + (l.quantity > 1 ? ' x' + l.quantity : '')).join(', ');
    let m = 'Hi ' + first + ', this is ' + c.business_name + '. Quote ' + q.id + ' (revision ' + q.revision + '): ' + desc + '. Total ' + money(q.price.total_cents);
    m += q.price.custom ? ' (final price).' : ', including ' + money(q.price.tax_cents) + ' tax.';
    if (q.customer_note) m += ' ' + q.customer_note;
    m += ' Reply to this text if you have questions. Reply STOP to opt out.';
    return m;
  }
  function localTime(ms, c) {
    return new Intl.DateTimeFormat('en-US', { timeZone: c.timezone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZoneName: 'short' }).format(new Date(ms));
  }
  function canSendNow(now, c) {
    if (c.demo_mode && !c.demo_quiet_hours) return true;
    const h = Number(new Intl.DateTimeFormat('en-US', { timeZone: c.timezone, hourCycle: 'h23', hour: '2-digit' }).format(new Date(now))) % 24;
    return h >= c.send_start_hour && h < c.send_end_hour;
  }
  function log(q, now, event, by, detail) {
    q.updated_at = iso(now);
    q.history.push({ at: iso(now), event, revision: q.revision, by: by || 'system', detail: detail || '' });
    if (q.history.length > 50) q.history.splice(0, q.history.length - 50);
  }
  function notice(st, q, event, text, now) {
    st.notices.push({ id: q.id + ':' + q.revision + ':' + event + ':' + now, quote_id: q.id, revision: q.revision, event, text, attempts: 0, created_at: iso(now) });
  }
  function reviewText(q, c) {
    if (q.status === 'needs_price') return 'Quote ' + q.id + ' revision ' + q.revision + ' for ' + q.customer_name + ' needs a price. Not in the price book: ' + q.price.missing.join(', ') + '. Nothing was sent to the customer.';
    return 'Quote ' + q.id + ' revision ' + q.revision + ' is waiting for approval. To: ' + q.phone + '. Message: ' + q.message + ' Expires ' + localTime(Date.parse(q.expires_at), c) + '.';
  }
  function setDraft(q, now, c) {
    q.price = price(q.items, q.custom_total_cents, c);
    q.status = q.price.missing.length ? 'needs_price' : 'pending';
    q.message = q.price.missing.length ? '' : message(q, c);
    if (q.message.length > 1500) fail(400, 'The customer message is too long. Use fewer items or a shorter note.');
    q.expires_at = iso(now + c.approval_hours * HOUR);
    q.reminder_at = iso(now + c.reminder_hours * HOUR);
    q.reminded = false;
    q.approved_by = null;
    q.approved_revision = null;
  }
  const OPEN = ['needs_price', 'pending'];
  const FINAL = ['sent', 'rejected', 'cancelled', 'expired'];

  function sweepState(st, now, c) {
    for (const q of Object.values(st.quotes)) {
      if (OPEN.includes(q.status) && now >= Date.parse(q.expires_at)) {
        q.status = 'expired';
        log(q, now, 'expired');
        notice(st, q, 'expired', 'Quote ' + q.id + ' revision ' + q.revision + ' expired. Nothing was sent to the customer. Revise it to start a new approval.', now);
      } else if (OPEN.includes(q.status) && !q.reminded && now >= Date.parse(q.reminder_at)) {
        q.reminded = true;
        log(q, now, 'reminded');
        notice(st, q, 'reminder', 'Reminder: ' + reviewText(q, c), now);
      }
      if (q.status === 'sending' && now - Date.parse(q.sending_at) >= 10 * MIN) {
        q.status = 'needs_review';
        log(q, now, 'needs_review', 'system', 'No send result was recorded.');
        notice(st, q, 'needs_review', 'Quote ' + q.id + ' has no recorded send result. Check Twilio before doing anything else.', now);
      }
    }
  }
  function prune(st, now, c) {
    for (const [id, q] of Object.entries(st.quotes)) {
      if (FINAL.includes(q.status) && now - Date.parse(q.updated_at) > c.retention_days * 24 * HOUR) delete st.quotes[id];
    }
  }
  function ownerOutbound(st) {
    if (!st.notices.length) return null;
    const batch = st.notices.slice(0, 20);
    const text = batch.map(n => n.text).join('\n\n');
    return { kind: 'owner', notice_ids: batch.map(n => n.id), text,
      payload: { text, content: text.length > 1900 ? text.slice(0, 1890) + '...' : text,
        notices: batch.map(n => ({ quote_id: n.quote_id, revision: n.revision, event: n.event, text: n.text })) } };
  }

  function run(state, source, body, settings, now) {
    const c = cfg(settings);
    let st = state && isObj(state.quotes) ? clone(state) : empty();
    if (!Array.isArray(st.notices)) st.notices = [];
    // Time-based changes persist even when the requested action is refused.
    sweepState(st, now, c);
    const before = clone(st);
    const done = (status, result, outbound) => ({ state: st, http_status: status, result, outbound: outbound || null });
    try {
      if (!(c.approval_hours > 0 && c.reminder_hours > 0 && c.reminder_hours < c.approval_hours))
        fail(500, 'Settings need approval_hours greater than reminder_hours, and both above zero.', 'bad_settings');
      if (source === 'sweep') {
        prune(st, now, c);
        return done(200, { ok: true, action: 'sweep', pending_notices: st.notices.length }, ownerOutbound(st));
      }
      if (!isObj(body)) fail(400, 'Send a JSON object.');
      if (source === 'intake') {
        if (body.action !== undefined && body.action !== 'submit') fail(403, 'The intake webhook only creates drafts.', 'forbidden_action');
        if (!validId(body.quote_id)) fail(400, 'quote_id is required: 1 to 64 letters, numbers, _ or -.');
        const p = phone(body.phone);
        if (!p) fail(400, 'phone must be a US 10 digit number or an international number starting with +.');
        if (body.sms_ok !== undefined && typeof body.sms_ok !== 'boolean') fail(400, 'sms_ok must be true or false.');
        const input = {
          customer_name: clean(body.customer_name, 80, true),
          phone: p, sms_ok: body.sms_ok === true,
          items: items(body.items),
          customer_note: clean(body.customer_note, 300, false)
        };
        const fingerprint = JSON.stringify(input);
        if (own(st.quotes, body.quote_id)) {
          const old = st.quotes[body.quote_id];
          if (old.fingerprint === fingerprint) return done(200, { ok: true, duplicate: true, quote: old });
          fail(409, 'This quote_id already exists with different details. Use the owner webhook to revise it.', 'conflict');
        }
        prune(st, now, c);
        if (Object.keys(st.quotes).length >= c.max_quotes) fail(507, 'Quote storage is full. Archive old quotes or move to a database.', 'storage_full');
        const q = Object.assign({ id: body.quote_id, revision: 1, custom_total_cents: null, created_at: iso(now), fingerprint, history: [], provider_id: null }, input);
        setDraft(q, now, c);
        log(q, now, 'created', 'intake');
        st.quotes[q.id] = q;
        notice(st, q, 'review', reviewText(q, c), now);
        return done(201, { ok: true, duplicate: false, quote: q }, ownerOutbound(st));
      }
      if (source !== 'owner') fail(403, 'Unknown entry point.', 'forbidden_action');
      const action = body.action;
      if (action === 'list') {
        const list = Object.values(st.quotes).filter(q => !body.status || q.status === body.status);
        return done(200, { ok: true, count: list.length, quotes: list });
      }
      if (action === 'reset') {
        if (!c.demo_mode) fail(403, 'Reset only works in demo mode.', 'forbidden_action');
        st = empty();
        return done(200, { ok: true, reset: true });
      }
      if (!validId(body.quote_id)) fail(400, 'quote_id is required.');
      if (!own(st.quotes, body.quote_id)) fail(404, 'Quote not found.', 'not_found');
      const q = st.quotes[body.quote_id];
      if (action === 'get') return done(200, { ok: true, quote: q });
      if (!['approve', 'reject', 'revise', 'cancel', 'resolve'].includes(action)) fail(400, 'Unknown action.');
      if (typeof body.approver !== 'string' || !c.approvers.includes(body.approver)) fail(403, 'approver is not on the allowed list.', 'forbidden_approver');
      if (!Number.isInteger(body.revision)) fail(400, 'revision is required as a whole number.');
      if (body.revision !== q.revision) fail(409, 'This approval or change is for revision ' + body.revision + '. The current revision is ' + q.revision + '. Review the current quote.', 'stale_revision');
      const by = body.approver;

      if (action === 'approve') {
        if (q.status !== 'pending') fail(409, 'Quote is ' + q.status + '. Only a pending quote can be approved.', 'wrong_status');
        if (!q.price.custom) {
          const current = price(q.items, null, c);
          if (JSON.stringify(current) !== JSON.stringify(q.price)) fail(409, 'The price book changed after this draft. Revise the quote and review the new price.', 'price_changed');
        }
        if (message(q, c) !== q.message) fail(409, 'The message settings changed after this draft. Revise the quote and review it again.', 'message_changed');
        if (!q.sms_ok) fail(409, 'The customer has not agreed to text messages. Nothing was sent.', 'no_consent');
        if ((c.opted_out || []).map(phone).includes(q.phone)) fail(409, 'The customer opted out. Nothing was sent.', 'opted_out');
        if (!canSendNow(now, c)) fail(409, 'It is outside sending hours in ' + c.timezone + '. Approve again during sending hours.', 'quiet_hours');
        q.status = 'sending';
        q.sending_at = iso(now);
        q.approved_by = by;
        q.approved_revision = q.revision;
        log(q, now, 'approved', by);
        st.notices = st.notices.filter(n => n.quote_id !== q.id);
        return done(200, { ok: true, quote: q }, {
          kind: 'customer', quote_id: q.id, revision: q.revision,
          To: q.phone, From: c.from_number || '', Body: q.message,
          demo_outcome: c.demo_mode && typeof body.demo_outcome === 'string' ? body.demo_outcome : 'sent'
        });
      }
      if (action === 'revise') {
        if (!['needs_price', 'pending', 'expired', 'send_failed', 'rejected'].includes(q.status))
          fail(409, 'Quote is ' + q.status + ' and cannot be revised.', 'wrong_status');
        if (body.items !== undefined) q.items = items(body.items);
        if (body.customer_name !== undefined) q.customer_name = clean(body.customer_name, 80, true);
        if (body.phone !== undefined) {
          const p = phone(body.phone);
          if (!p) fail(400, 'phone is invalid.');
          q.phone = p;
        }
        if (body.sms_ok !== undefined) {
          if (typeof body.sms_ok !== 'boolean') fail(400, 'sms_ok must be true or false.');
          q.sms_ok = body.sms_ok;
        }
        if (body.customer_note !== undefined) q.customer_note = clean(body.customer_note, 300, false);
        q.custom_total_cents = body.custom_total_cents === undefined ? null : body.custom_total_cents;
        q.revision += 1;
        setDraft(q, now, c);
        log(q, now, 'revised', by);
        st.notices = st.notices.filter(n => n.quote_id !== q.id);
        notice(st, q, 'review', reviewText(q, c), now);
        return done(200, { ok: true, quote: q }, ownerOutbound(st));
      }
      if (action === 'reject' || action === 'cancel') {
        if (!['needs_price', 'pending', 'expired', 'send_failed'].includes(q.status))
          fail(409, 'Quote is ' + q.status + ' and cannot be ' + (action === 'reject' ? 'rejected' : 'cancelled') + '.', 'wrong_status');
        q.status = action === 'reject' ? 'rejected' : 'cancelled';
        log(q, now, q.status, by, clean(body.reason, 300, false));
        st.notices = st.notices.filter(n => n.quote_id !== q.id);
        return done(200, { ok: true, quote: q });
      }
      if (action === 'resolve') {
        if (q.status !== 'needs_review') fail(409, 'Only a quote that needs review can be resolved.', 'wrong_status');
        if (body.outcome === 'sent') {
          q.status = 'sent';
          q.provider_id = clean(body.provider_id, 100, false) || null;
        } else if (body.outcome === 'not_sent') {
          q.status = 'send_failed';
        } else fail(400, 'outcome must be sent or not_sent.');
        log(q, now, 'resolved_' + body.outcome, by);
        st.notices = st.notices.filter(n => n.quote_id !== q.id);
        return done(200, { ok: true, quote: q });
      }
    } catch (e) {
      if (!(e instanceof Err)) throw e;
      st = before;
      return done(e.status, { ok: false, error: e.code, message: e.message });
    }
  }

  function statusOf(r) {
    if (!r) return 0;
    const n = Number(r.statusCode !== undefined ? r.statusCode : r.status);
    return Number.isFinite(n) ? n : 0;
  }
  function record(state, plan, response, settings, now) {
    const c = cfg(settings);
    const st = clone(state);
    const out = plan.outbound;
    let result = clone(plan.result);
    let http_status = plan.http_status;
    if (!out) return { state: st, http_status, result };
    const code = statusOf(response);
    let body = response && response.body !== undefined ? response.body : {};
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    if (!isObj(body)) body = {};
    const ok = code >= 200 && code < 300;

    if (out.kind === 'owner') {
      if (ok) {
        st.notices = st.notices.filter(n => !out.notice_ids.includes(n.id));
      } else {
        for (const n of st.notices) if (out.notice_ids.includes(n.id)) n.attempts += 1;
        const dropped = st.notices.filter(n => n.attempts >= 3);
        for (const n of dropped) {
          if (own(st.quotes, n.quote_id)) log(st.quotes[n.quote_id], now, 'owner_notice_failed', 'system', n.event);
        }
        st.notices = st.notices.filter(n => n.attempts < 3);
        // Move failed notices behind newer ones so later notices are not blocked.
        const failed = st.notices.filter(n => out.notice_ids.includes(n.id));
        st.notices = st.notices.filter(n => !out.notice_ids.includes(n.id)).concat(failed);
      }
      result.owner_notified = ok;
      if (result.quote && own(st.quotes, result.quote.id)) result.quote = st.quotes[result.quote.id];
      return { state: st, http_status, result };
    }

    const q = st.quotes[out.quote_id];
    if (!q || q.status !== 'sending' || q.revision !== out.revision) {
      return { state: st, http_status: 409, result: { ok: false, error: 'wrong_status', message: 'No matching send was in progress.' } };
    }
    if (ok && typeof body.sid === 'string' && body.sid) {
      q.status = 'sent';
      q.provider_id = body.sid;
      q.sent_at = iso(now);
      log(q, now, 'sent', 'system', body.sid);
    } else if (code >= 400 && code < 500 && code !== 408) {
      q.status = 'send_failed';
      log(q, now, 'send_failed', 'system', 'HTTP ' + code + (body.code ? ', provider code ' + body.code : ''));
      notice(st, q, 'send_failed', 'Quote ' + q.id + ' was rejected by the text provider (HTTP ' + code + '). Nothing was sent. Fix the problem, revise the quote, and approve it again.', now);
      http_status = 502;
    } else {
      q.status = 'needs_review';
      log(q, now, 'needs_review', 'system', code ? 'HTTP ' + code : 'No response');
      notice(st, q, 'needs_review', 'Quote ' + q.id + ': unknown send result. Check Twilio, then resolve it as sent or not_sent. It will not be sent again automatically.', now);
      http_status = 502;
    }
    result = { ok: q.status === 'sent', quote: q };
    return { state: st, http_status, result };
  }

  function demoResponse(out) {
    if (!out) return {};
    if (out.kind === 'owner') return { statusCode: 200, body: { ok: true } };
    if (out.demo_outcome === 'rejected') return { statusCode: 400, body: { code: 21211, message: 'Demo: invalid number' } };
    if (out.demo_outcome === 'timeout') return { statusCode: 0, body: {} };
    return { statusCode: 201, body: { sid: 'SM_demo_' + out.quote_id + '_' + out.revision } };
  }

  return { DEFAULTS, empty, run, record, demoResponse, phone, price, cfg, MIN, HOUR };
})();
if (typeof module !== 'undefined') module.exports = QA;
