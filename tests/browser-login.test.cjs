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
  assert.deepStrictEqual(B.findBrowser(env, (p) => p === edge, 'win32'), { exe: edge, name: 'Microsoft Edge' });
  assert.deepStrictEqual(B.findBrowser(env, (p) => p === edge || p === chrome, 'win32'), { exe: chrome, name: 'Google Chrome' });
  assert.strictEqual(B.findBrowser(env, () => false, 'win32'), null);
});

test('on a Mac, finds Chrome first, then Edge, in Applications', () => {
  const env = { HOME: '/Users/me' };
  const edge = path.join('/Users/me', 'Applications', 'Microsoft Edge.app', 'Contents', 'MacOS', 'Microsoft Edge');
  const chrome = path.join('/Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome');
  assert.deepStrictEqual(B.findBrowser(env, (p) => p === edge, 'darwin'), { exe: edge, name: 'Microsoft Edge' });
  assert.deepStrictEqual(B.findBrowser(env, (p) => p === edge || p === chrome, 'darwin'), { exe: chrome, name: 'Google Chrome' });
  assert.strictEqual(B.findBrowser(env, () => false, 'darwin'), null);
});

test('DevTools cookies become Electron cookies', () => {
  assert.deepStrictEqual(B.toElectronCookie({ name: 'sessionid', value: 'v', domain: '.instagram.com', path: '/', secure: true, httpOnly: true, session: false, expires: 1900000000, sameSite: 'Lax' }), {
    url: 'https://instagram.com/', name: 'sessionid', value: 'v', path: '/', secure: true, httpOnly: true, domain: '.instagram.com', expirationDate: 1900000000, sameSite: 'lax',
  });
  const c = B.toElectronCookie({ name: 'x', value: 'y', domain: 'www.instagram.com', path: '/a', session: true, expires: -1 });
  assert.strictEqual(c.url, 'https://www.instagram.com/a');
  assert.ok(!('domain' in c) && !('expirationDate' in c));
});

test('Electron cookies become DevTools cookies, and the browser presents itself as Chrome or Edge', () => {
  const d = B.fromElectronCookie({ name: 'sessionid', value: 'v', domain: '.instagram.com', hostOnly: false, path: '/', secure: true, httpOnly: true, expirationDate: 2e9, sameSite: 'no_restriction' });
  assert.deepStrictEqual(d, { name: 'sessionid', value: 'v', domain: '.instagram.com', path: '/', secure: true, httpOnly: true, expires: 2e9, sameSite: 'None' });
  const h = B.fromElectronCookie({ name: 'x', value: 'y', domain: 'www.instagram.com', hostOnly: true, path: '/' });
  assert.strictEqual(h.url, 'https://www.instagram.com/');
  assert.ok(!('domain' in h));
  const m = B.uaMetadata('HeadlessChrome/142.0.7444.60', 'C:/x/chrome.exe');
  assert.deepStrictEqual(m.brands.map((b) => b.brand + ' ' + b.version), ['Not)A;Brand 8', 'Chromium 142', 'Google Chrome 142']);
  assert.strictEqual(m.fullVersion, '142.0.7444.60');
  assert.strictEqual(B.uaMetadata('HeadlessChrome/142.0.1.2', 'C:/x/msedge.exe').brands[2].brand, 'Microsoft Edge');
});

test('waits for the login cookie in the real browser, then closes it', { skip: CHROME ? false : 'set BAIXADOR_TEST_CHROME', timeout: 90000 }, async () => {
  const srv = http.createServer((req, res) => {
    if (req.url === '/login') {
      res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'csrftoken=t1; Path=/; Max-Age=3600' });
      res.end('<script>setTimeout(()=>{document.cookie="sessionid=abc123; path=/; max-age=3600"},1500)</script>entrando');
    } else if (req.url === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' }).end('User-agent: *');
    } else if (req.url === '/api/me') {
      const logged = /sessionid=abc123/.test(req.headers.cookie || '');
      res.writeHead(logged ? 200 : 401, { 'content-type': 'application/json' }).end(JSON.stringify(logged ? { user: 'pedro', ua: req.headers['user-agent'], app: req.headers['x-ig-app-id'] || null, csrf: req.headers['x-csrftoken'] || null, ch: req.headers['sec-ch-ua'] || '' } : { message: 'login_required' }));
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
    const page = B.createPageSession({ exe: CHROME, profileDir, origin, userAgent: 'Mozilla/5.0 TesteUA Chrome/999.0.0.0', doneCookie: 'sessionid', csrf: { cookie: 'csrftoken', header: 'X-CSRFToken' }, extraArgs: ['--no-sandbox'] });
    try {
      const r = await page.getJson(origin + '/api/me', { 'X-IG-App-ID': '936619743392459' });
      assert.strictEqual(r.status, 200, r.text);
      const d = JSON.parse(r.text);
      assert.deepStrictEqual([d.user, d.app], ['pedro', '936619743392459']);
      assert.match(d.ua, /TesteUA/);
      // The CSRF header comes from the page's own cookie; the Client Hints say Google Chrome.
      assert.strictEqual(d.csrf, 't1');
      assert.match(d.ch, /Google Chrome/);
      assert.ok(!/Headless/i.test(d.ch), d.ch);
      assert.strictEqual(r.url, origin + '/api/me');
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
    // A profile that lost the login gets the cookies the program kept.
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-prof-'));
    const logs = [];
    const page3 = B.createPageSession({
      exe: CHROME,
      profileDir: empty,
      origin,
      doneCookie: 'sessionid',
      seedCookies: async () => [B.fromElectronCookie({ name: 'sessionid', value: 'abc123', domain: '127.0.0.1', hostOnly: false, path: '/' })],
      extraArgs: ['--no-sandbox'],
      log: (l) => logs.push(l),
    });
    try {
      const d = JSON.parse((await page3.getJson(origin + '/api/me')).text);
      assert.strictEqual(d.user, 'pedro');
      assert.ok(logs.some((l) => /sem sessionid/.test(l)) && logs.some((l) => /1 cookies do programa/.test(l)), logs.join('\n'));
    } finally {
      page3.close();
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

test('reads the user name and the collections of the "Salvos" page inside the hidden browser', { skip: CHROME ? false : 'set BAIXADOR_TEST_CHROME', timeout: 90000 }, async () => {
  const IG = require('../src/main/instagram.cjs');
  // A "Salvos" page that draws its tiles late, and more of them only after scrolling.
  const page = `<!doctype html><body style="margin:0"><div id="g"></div><script>
    const tiles = [['/pedro/saved/all-posts/','Todas as publicações'],['/pedro/saved/refer%C3%AAncias/111/','Referências'],['/pedro/saved/receitas/222/','Receitas']];
    const more = [['/pedro/saved/viagem-2025/333/','Viagem 2025']];
    function add(list){ for (const [h,t] of list){ const a=document.createElement('a'); a.href=h; a.style.cssText='display:block;height:900px'; a.innerHTML='<div style="background-image:url(&quot;/c'+t.length+'.jpg&quot;)"></div><span>'+t+'</span>'; g.appendChild(a);} }
    setTimeout(()=>add(tiles),1500);
    let done=false; addEventListener('scroll',()=>{ if(!done && scrollY>1000){ done=true; setTimeout(()=>add(more),800);} });
  </script></body>`;
  const srv = http.createServer((req, res) => {
    if (req.url === '/robots.txt') return res.writeHead(200, { 'content-type': 'text/plain' }).end('User-agent: *');
    if (req.url === '/pedro/saved/') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page);
    if (req.url === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end('<script>x={"viewer":{"id":"42","username":"pedro"},"other":{"id":"7","username":"outro"}}</script>');
    res.writeHead(404, { 'content-type': 'text/html' }).end('<!DOCTYPE html>nada');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${srv.address().port}`;
  const s = B.createPageSession({ exe: CHROME, profileDir: fs.mkdtempSync(path.join(os.tmpdir(), 'bx-prof-')), origin, extraArgs: ['--no-sandbox'] });
  try {
    assert.strictEqual(await s.evaluate(IG.findUsernameJs('42')), 'pedro');
    assert.strictEqual(await s.evaluate(IG.findUsernameJs('7')), 'outro');
    const at = await s.goto(origin + '/pedro/saved/');
    assert.strictEqual(at, origin + '/pedro/saved/');
    const r = await s.evaluate(IG.SAVED_LINKS_JS, 90000);
    const list = IG.collectionsFromLinks(r.links);
    assert.deepStrictEqual(list.map((c) => [c.id, c.name]), [['111', 'Referências'], ['222', 'Receitas'], ['333', 'Viagem 2025']]);
    assert.match(list[0].cover, /\/c11\.jpg$/);
  } finally {
    s.close();
    srv.close();
  }
});
