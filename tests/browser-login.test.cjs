'use strict';
// Signing in through the real browser: a page "logs in" by setting a cookie, and the program
// must pick it up, keep only the site's cookies, and close the browser.
// Needs BAIXADOR_TEST_CHROME=<path to a Chrome/Chromium/Edge>; runs it headless.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const B = require('../src/main/browser-login.cjs');

const CHROME = process.env.BAIXADOR_TEST_CHROME;

test('finds Chrome first, then Edge, in the usual Windows folders', () => {
  const env = { PROGRAMFILES: 'C:\\PF', 'PROGRAMFILES(X86)': 'C:\\PF86', LOCALAPPDATA: 'C:\\L' };
  const edge = path.join('C:\\PF86', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
  const chrome = path.join('C:\\L', 'Google', 'Chrome', 'Application', 'chrome.exe');
  assert.deepStrictEqual(B.findBrowser(env, (p) => p === edge), { exe: edge, name: 'Microsoft Edge' });
  assert.deepStrictEqual(B.findBrowser(env, (p) => p === edge || p === chrome), { exe: chrome, name: 'Google Chrome' });
  assert.strictEqual(B.findBrowser(env, () => false), null);
});

test('DevTools cookies become Electron cookies', () => {
  assert.deepStrictEqual(B.toElectronCookie({ name: 'sessionid', value: 'v', domain: '.instagram.com', path: '/', secure: true, httpOnly: true, session: false, expires: 1900000000, sameSite: 'Lax' }), {
    url: 'https://instagram.com/', name: 'sessionid', value: 'v', path: '/', secure: true, httpOnly: true, domain: '.instagram.com', expirationDate: 1900000000, sameSite: 'lax',
  });
  const c = B.toElectronCookie({ name: 'x', value: 'y', domain: 'www.instagram.com', path: '/a', session: true, expires: -1 });
  assert.strictEqual(c.url, 'https://www.instagram.com/a');
  assert.ok(!('domain' in c) && !('expirationDate' in c));
});

test('waits for the login cookie in the real browser, then closes it', { skip: CHROME ? false : 'set BAIXADOR_TEST_CHROME', timeout: 90000 }, async () => {
  const srv = http.createServer((req, res) => {
    if (req.url === '/login') {
      res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'csrftoken=t1; Path=/' });
      res.end('<script>setTimeout(()=>{document.cookie="sessionid=abc123; path=/; max-age=3600"},1500)</script>entrando');
    } else if (req.url === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' }).end('User-agent: *');
    } else if (req.url === '/api/me') {
      const logged = /sessionid=abc123/.test(req.headers.cookie || '');
      res.writeHead(logged ? 200 : 401, { 'content-type': 'application/json' }).end(JSON.stringify(logged ? { user: 'pedro', ua: req.headers['user-agent'], app: req.headers['x-ig-app-id'] || null } : { message: 'login_required' }));
    } else res.writeHead(404).end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-prof-'));
  try {
    const started = Date.now();
    const got = await B.loginWithBrowser({
      exe: CHROME,
      profileDir,
      url: `http://127.0.0.1:${srv.address().port}/login`,
      domains: ['127.0.0.1'],
      doneCookie: { domain: '127.0.0.1', name: 'sessionid' },
      extraArgs: ['--headless=new', '--no-sandbox', '--disable-gpu'],
    });
    assert.ok(got, 'got cookies');
    const { cookies } = got;
    assert.match(got.userAgent, /Chrome\//);
    const names = cookies.map((c) => c.name).sort();
    assert.deepStrictEqual(names, ['csrftoken', 'sessionid']);
    assert.strictEqual(cookies.find((c) => c.name === 'sessionid').value, 'abc123');
    assert.ok(Date.now() - started >= 1500);

    // Later, the same profile is opened without a window and asks the site from inside its page.
    const origin = `http://127.0.0.1:${srv.address().port}`;
    const page = B.createPageSession({ exe: CHROME, profileDir, origin, userAgent: 'Mozilla/5.0 TesteUA Chrome/999.0.0.0', extraArgs: ['--no-sandbox'] });
    try {
      const r = await page.getJson(origin + '/api/me', { 'X-IG-App-ID': '936619743392459' });
      assert.strictEqual(r.status, 200, r.text);
      const d = JSON.parse(r.text);
      assert.deepStrictEqual([d.user, d.app], ['pedro', '936619743392459']);
      assert.match(d.ua, /TesteUA/);
      assert.strictEqual(JSON.parse((await page.getJson(origin + '/api/me')).text).user, 'pedro');
    } finally {
      page.close();
    }
    // Without a recorded user agent it still never says "HeadlessChrome".
    await new Promise((r) => setTimeout(r, 1500));
    const page2 = B.createPageSession({ exe: CHROME, profileDir, origin, extraArgs: ['--no-sandbox'] });
    try {
      const d = JSON.parse((await page2.getJson(origin + '/api/me')).text);
      assert.strictEqual(d.user, 'pedro');
      assert.ok(!/Headless/.test(d.ua) && /Chrome\//.test(d.ua), d.ua);
    } finally {
      page2.close();
    }
  } finally {
    srv.close();
  }
});

test('closing the browser before signing in gives up quietly', { skip: CHROME ? false : 'set BAIXADOR_TEST_CHROME', timeout: 60000 }, async () => {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-prof-'));
  const p = B.loginWithBrowser({ exe: CHROME, profileDir, url: 'about:blank', domains: ['instagram.com'], doneCookie: { domain: 'instagram.com', name: 'sessionid' }, extraArgs: ['--headless=new', '--no-sandbox', '--disable-gpu'] });
  // Close it "by hand" a moment later, as the user would.
  setTimeout(async () => {
    const port = fs.readFileSync(path.join(profileDir, 'DevToolsActivePort'), 'utf8').split('\n')[0];
    const v = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json());
    const ws = new WebSocket(v.webSocketDebuggerUrl);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
  }, 2500);
  assert.strictEqual(await p, null);
});
