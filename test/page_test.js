// Needs puppeteer-core and Chrome. Run: node test/page_test.js [url]
const fs = require('fs'), path = require('path');
const puppeteer = require('puppeteer-core');
const root = path.join(__dirname, '..');
let url = process.argv[2];
if (!url) {
  const html = fs.readFileSync(path.join(root, 'src/page.html'), 'utf8').replace('/*LOGIC*/', () => fs.readFileSync(path.join(root, 'logic.js'), 'utf8'));
  fs.writeFileSync('/tmp/qa-page.html', html);
  url = 'file:///tmp/qa-page.html';
}
(async () => {
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const errors = [], requests = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => {
    if (m.type() !== 'error') return;
    const text = m.text();
    // Cloudflare adds an analytics script on the custom domain. The page's CSP blocks it.
    if (text.includes('static.cloudflareinsights.com') && text.includes('Content Security Policy')) {
      console.log('note blocked Cloudflare analytics script');
      return;
    }
    errors.push(text);
  });
  page.on('request', r => requests.push(r.url()));
  const resp = await page.goto(url, { waitUntil: 'networkidle0' });
  const start = requests.length;
  let pass = 0, fail = 0;
  const ok = (c, n, x) => { if (c) { pass++; console.log('ok   ' + n); } else { fail++; console.log('FAIL ' + n + (x !== undefined ? ' ' + JSON.stringify(x) : '')); } };
  const txt = s => page.$eval(s, e => e.textContent);
  const click = id => page.click('#' + id);
  const status = async () => (await page.$('#status')) ? txt('#status') : '';

  if (resp) ok(resp.status() === 200, 'page loads');
  ok((await txt('#quote')).includes('No quote yet'), 'starts empty');
  await click('create');
  ok(await status() === 'pending', 'draft is pending');
  ok((await txt('#texts')).includes('No customer texts'), 'no text before approval');
  ok((await txt('#notices')).includes('waiting for approval'), 'owner notification shown');
  await click('revise');
  ok((await txt('#quote')).includes('revision 2') && (await txt('#quote')).includes('$225.00'), 'revision changes price');
  await click('stale');
  ok(await status() === 'pending' && (await txt('#verdict')).includes('current revision is 2'), 'stale approval refused');
  await click('approve');
  ok(await status() === 'sent', 'current revision sent');
  await click('approve');
  ok(await page.$$eval('#texts .alert', a => a.length) === 1, 'only one customer text');

  await click('reset'); await click('create'); await click('plus12');
  ok((await txt('#notices')).includes('Reminder:'), 'reminder shown');
  await click('plus48'); await click('approve');
  ok(await status() === 'expired' && (await txt('#texts')).includes('No customer texts'), 'expired quote not sent');

  await click('reset'); await page.select('#service', 'custom_job'); await click('create');
  ok(await status() === 'needs price', 'custom job needs price');
  await click('revise'); await click('reject');
  ok(await status() === 'rejected', 'reject works');

  await click('reset'); await page.select('#service', 'drain_cleaning'); await click('create');
  await page.select('#outcome', 'timeout'); await click('approve');
  ok(await status() === 'needs review', 'timeout needs review');
  await click('resolveSent');
  ok(await status() === 'sent', 'resolve works');

  ok(requests.length === start, 'no network requests after load', requests.slice(start));
  const info = await page.evaluate(() => ({
    forms: document.forms.length,
    storage: localStorage.length + sessionStorage.length,
    cookies: document.cookie,
    text: document.documentElement.outerHTML,
    repo: !!document.querySelector('a[href="https://github.com/nobsai-hq/quote-approval-gate"]')
  }));
  ok(info.forms === 0 && info.storage === 0 && !info.cookies, 'no forms, storage, or cookies');
  ok(!info.text.includes(String.fromCharCode(8212)), 'no em dash');
  ok(info.text.includes('Want it set up on your number? DM SETUP to @nobsaiHQ on X') && info.repo, 'CTA and repo link present');
  await click('reset'); await click('create');
  if (process.env.SCREENSHOT) await page.screenshot({ path: process.env.SCREENSHOT, fullPage: true });
  await page.setViewport({ width: 390, height: 844 });
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'mobile layout has no horizontal scroll');
  ok(errors.length === 0, 'no browser errors', errors);
  await browser.close();
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
