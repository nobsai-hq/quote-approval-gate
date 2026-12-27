// Fake Twilio and owner notification server. Local only.
const http = require('http');
const state = { sms: [], owner: [], badAuth: 0, ownerStatus: 200 };

http.createServer((req, res) => {
  let raw = '';
  req.on('data', d => raw += d);
  req.on('end', () => {
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url === '/state') return send(200, state);
    if (req.url === '/control') { Object.assign(state, JSON.parse(raw || '{}')); return send(200, { ok: true }); }
    if (req.url === '/owner') {
      if (req.headers['x-owner-test'] !== 'fake-owner-hook') { state.badAuth++; return send(401, {}); }
      const body = JSON.parse(raw);
      state.owner.push({ status: state.ownerStatus, body });
      return send(state.ownerStatus, { ok: state.ownerStatus === 200 });
    }
    if (req.url === '/2010-04-01/Accounts/ACtest0000000000000000000000000000/Messages.json') {
      const expected = 'Basic ' + Buffer.from('ACtest0000000000000000000000000000:test-token').toString('base64');
      if (req.headers.authorization !== expected) { state.badAuth++; return send(401, {}); }
      const form = Object.fromEntries(new URLSearchParams(raw));
      state.sms.push(form);
      if (form.To === '+15550100140') return send(400, { code: 21211, message: 'Invalid To' });
      if (form.To === '+15550100150') return send(500, { message: 'Server error' });
      if (form.To === '+15550100160') return; // hang until the client times out
      return send(201, { sid: 'SM' + String(state.sms.length).padStart(32, '0'), status: 'queued' });
    }
    send(404, {});
  });
}).listen(7791, '127.0.0.1', () => console.log('fake API on 7791'));
