'use strict';
// Signing in with the computer's own browser (Edge or Chrome). Instagram and Google often refuse
// or stall a login inside an app window, but not in the real browser. So the program opens the
// browser with a separate, empty profile of its own (never the user's normal one), the user signs
// in there, and the program reads that profile's cookies through the browser's DevTools port and
// closes it. Free of Electron so it can be tested with any Chromium.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Edge comes with Windows; Chrome is preferred when installed. On a Mac, either from Applications. */
function findBrowser(env = process.env, exists = fs.existsSync, platform = process.platform) {
  if (env.BAIXADOR_BROWSER) return exists(env.BAIXADOR_BROWSER) ? { exe: env.BAIXADOR_BROWSER, name: 'navegador' } : null;
  if (platform === 'darwin') {
    for (const name of ['Google Chrome', 'Microsoft Edge'])
      for (const root of ['/Applications', path.join(env.HOME || '', 'Applications')]) {
        const exe = path.join(root, `${name}.app`, 'Contents', 'MacOS', name);
        if (exists(exe)) return { exe, name };
      }
    return null;
  }
  const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean);
  const options = [
    ['Google Chrome', ['Google', 'Chrome', 'Application', 'chrome.exe']],
    ['Microsoft Edge', ['Microsoft', 'Edge', 'Application', 'msedge.exe']],
  ];
  for (const [name, parts] of options) for (const r of roots) {
    const exe = path.join(r, ...parts);
    if (exists(exe)) return { exe, name };
  }
  return null;
}

/** A tiny DevTools client over the browser's WebSocket. */
async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('não deu para falar com o navegador'));
  });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    const w = waiting.get(msg.id);
    if (!w) return;
    waiting.delete(msg.id);
    if (msg.error) w.reject(new Error(msg.error.message));
    else w.resolve(msg.result);
  };
  ws.onclose = () => {
    for (const w of waiting.values()) w.reject(new Error('closed'));
    waiting.clear();
  };
  return {
    send: (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        const n = ++id;
        // A closed browser may never answer: give up after a while (a slow PC can take seconds to start one).
        const t = setTimeout(() => waiting.delete(n) && reject(new Error('timeout')), method === 'Runtime.evaluate' || method === 'Page.navigate' ? 60000 : 20000);
        const done = (fn) => (v) => (clearTimeout(t), fn(v));
        waiting.set(n, { resolve: done(resolve), reject: done(reject) });
        try {
          ws.send(JSON.stringify(sessionId ? { id: n, method, params, sessionId } : { id: n, method, params }));
        } catch (e) {
          waiting.delete(n);
          done(reject)(e);
        }
      }),
    close: () => ws.close(),
  };
}

async function devtoolsUrl(profileDir, child, timeoutMs) {
  const file = path.join(profileDir, 'DevToolsActivePort');
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (child.exitCode != null) throw new Error('o navegador fechou antes de abrir');
    try {
      const [port, p] = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      if (port && p) return `ws://127.0.0.1:${port.trim()}${p.trim()}`;
    } catch {}
    await sleep(250);
  }
  throw new Error('o navegador não respondeu');
}

/**
 * Opens `url` in the browser and waits until a cookie named `doneCookie.name` exists for
 * `doneCookie.domain`. Resolves with { cookies (every cookie of `domains`), userAgent }, or null
 * if the user closed the browser first. `extraArgs` is only for the tests (e.g. --headless).
 */
async function loginWithBrowser({ exe, profileDir, url, domains, doneCookie, extraArgs = [], timeoutMs = 15 * 60 * 1000, log = () => {} }) {
  fs.mkdirSync(profileDir, { recursive: true });
  fs.rmSync(path.join(profileDir, 'DevToolsActivePort'), { force: true });
  const args = [`--user-data-dir=${profileDir}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--new-window', ...extraArgs, url];
  const child = spawn(exe, args, { stdio: 'ignore', detached: false });
  const exited = new Promise((r) => child.once('exit', r));
  child.once('error', (e) => log('navegador: ' + e.message));
  const cdp = await connect(await devtoolsUrl(profileDir, child, 30000));
  const matches = (c, d) => c.domain === d || c.domain === '.' + d || c.domain.endsWith('.' + d);
  try {
    const until = Date.now() + timeoutMs;
    let closed = false;
    exited.then(() => (closed = true));
    while (!closed && Date.now() < until) {
      let cookies;
      try {
        ({ cookies } = await cdp.send('Storage.getCookies'));
      } catch {
        break; // the browser was closed
      }
      if (cookies.some((c) => c.name === doneCookie.name && c.value && matches(c, doneCookie.domain))) {
        await sleep(1500); // let the site finish writing its other cookies
        ({ cookies } = await cdp.send('Storage.getCookies'));
        const { userAgent } = await cdp.send('Browser.getVersion').catch(() => ({}));
        return { cookies: cookies.filter((c) => domains.some((d) => matches(c, d))), userAgent: userAgent || null };
      }
      await sleep(1000);
    }
    return null;
  } finally {
    await cdp.send('Browser.close').catch(() => {});
    cdp.close();
    setTimeout(() => child.exitCode == null && child.kill(), 3000).unref();
  }
}

/** What the browser tells sites about itself (Client Hints), as the normal Chrome/Edge would. */
function uaMetadata(product, exe) {
  const full = String(product || '').split('/')[1] || '0.0.0.0';
  const major = full.split('.')[0];
  const brand = /msedge/i.test(exe || '') ? 'Microsoft Edge' : 'Google Chrome';
  const list = (v, filler) => [
    { brand: 'Not)A;Brand', version: filler },
    { brand: 'Chromium', version: v },
    { brand, version: v },
  ];
  const platform = { win32: 'Windows', darwin: 'macOS' }[process.platform] || 'Linux';
  return { brands: list(major, '8'), fullVersionList: list(full, '8.0.0.0'), fullVersion: full, platform, platformVersion: platform === 'Windows' ? '15.0.0' : '', architecture: 'x86', model: '', mobile: false, bitness: '64', wow64: false };
}

/**
 * The same browser profile, opened without a window, with one tab on `origin`. `getJson(url)`
 * runs fetch() inside that tab, so the site sees its own page asking, with the cookies, headers
 * and browser of the login. Closes itself after `idleMs` without use.
 * - `doneCookie`: the cookie that means "signed in". If the profile lacks it, `seedCookies()`
 *   (DevTools-shaped cookies, e.g. the ones the program kept) are put into the browser first.
 * - `csrf`: { cookie, header } — the header is filled from the page's own cookie at each request.
 */
function createPageSession({ exe, profileDir, origin, userAgent = null, doneCookie = null, seedCookies = null, csrf = null, extraArgs = [], idleMs = 3 * 60 * 1000, log = () => {} }) {
  let state = null; // { child, cdp, sid }
  let idle = null;
  const host = new URL(origin).hostname.replace(/^www\./, '');
  const ofSite = (c) => c.domain === host || c.domain.endsWith('.' + host);

  async function open() {
    fs.rmSync(path.join(profileDir, 'DevToolsActivePort'), { force: true });
    const args = [`--user-data-dir=${profileDir}`, '--remote-debugging-port=0', '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu', ...(userAgent ? [`--user-agent=${userAgent}`] : []), ...extraArgs, 'about:blank'];
    const child = spawn(exe, args, { stdio: 'ignore' });
    child.once('error', (e) => log('navegador: ' + e.message));
    const cdp = await connect(await devtoolsUrl(profileDir, child, 30000));
    try {
      // Is the login still in this profile? If not, give it the cookies the program kept.
      const { cookies } = await cdp.send('Storage.getCookies');
      const mine = cookies.filter(ofSite);
      const signed = !doneCookie || mine.some((c) => c.name === doneCookie && c.value);
      log(`navegador escondido: ${mine.length} cookies de ${host}${signed ? '' : `, sem ${doneCookie}`}`);
      if (!signed && seedCookies) {
        const seed = (await seedCookies().catch(() => [])) || [];
        if (seed.length) {
          await cdp.send('Storage.setCookies', { cookies: seed });
          log(`navegador escondido: ${seed.length} cookies do programa colocados`);
        }
      }
      const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      // Never announce "HeadlessChrome", in the user agent or in the Client Hints: present the
      // browser as the normal Chrome/Edge it is.
      const v = await cdp.send('Browser.getVersion');
      const ua = userAgent || v.userAgent.replace('HeadlessChrome', 'Chrome');
      await cdp.send('Emulation.setUserAgentOverride', { userAgent: ua, userAgentMetadata: uaMetadata(v.product, exe) }, sessionId);
      await cdp.send('Page.enable', {}, sessionId);
      await cdp.send('Page.navigate', { url: origin + '/robots.txt' }, sessionId);
      // Wait until the tab is on the site (robots.txt is tiny and needs no scripts).
      for (let i = 0; i < 60; i++) {
        const r = await cdp.send('Runtime.evaluate', { expression: 'location.origin + "|" + document.readyState', returnByValue: true }, sessionId).catch(() => null);
        const val = r && r.result && r.result.value;
        if (val && val.startsWith(origin) && val.endsWith('complete')) break;
        await sleep(250);
      }
      child.once('exit', () => (state = null));
      return { child, cdp, sid: sessionId };
    } catch (err) {
      cdp.send('Browser.close').catch(() => {});
      cdp.close();
      setTimeout(() => child.exitCode == null && child.kill(), 3000).unref();
      throw err;
    }
  }

  function close() {
    clearTimeout(idle);
    const s = state;
    state = null;
    if (!s) return;
    s.cdp.send('Browser.close').catch(() => {});
    s.cdp.close();
    setTimeout(() => s.child.exitCode == null && s.child.kill(), 3000).unref();
  }

  let opening = null;
  /** Resolves with { status, text, url } (url: where the request ended, after redirects). */
  async function getJson(url, headers = {}) {
    clearTimeout(idle);
    if (!state) {
      opening = opening || open().finally(() => (opening = null));
      state = await opening;
    }
    const c = csrf ? `{ const m = document.cookie.match(/(?:^|; )${csrf.cookie}=([^;]+)/); if (m) h[${JSON.stringify(csrf.header)}] = decodeURIComponent(m[1]); }` : '';
    const expr = `(() => { const h = ${JSON.stringify(headers)}; ${c} return fetch(${JSON.stringify(url)}, { credentials: 'include', headers: h }).then(async (r) => ({ status: r.status, url: r.url, text: await r.text() })); })()`;
    try {
      const r = await state.cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, state.sid);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text);
      return r.result.value;
    } catch (err) {
      close();
      throw err;
    } finally {
      idle = setTimeout(close, idleMs);
      if (idle.unref) idle.unref();
    }
  }

  async function ready() {
    clearTimeout(idle);
    if (!state) {
      opening = opening || open().finally(() => (opening = null));
      state = await opening;
    }
  }
  function rest() {
    idle = setTimeout(close, idleMs);
    if (idle.unref) idle.unref();
  }

  /** Runs `expression` (may be a promise) in the tab and resolves with its value. */
  async function evaluate(expression, timeoutMs = 60000) {
    await ready();
    try {
      const r = await state.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: timeoutMs }, state.sid);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text);
      return r.result.value;
    } finally {
      rest();
    }
  }

  /** Opens `url` in the tab and waits until it has loaded. Resolves with where it ended up. */
  async function goto(url) {
    await ready();
    try {
      await state.cdp.send('Page.navigate', { url }, state.sid);
      await sleep(500);
      for (let i = 0; i < 120; i++) {
        const r = await state.cdp.send('Runtime.evaluate', { expression: 'location.href + "|" + document.readyState', returnByValue: true }, state.sid).catch(() => null);
        const v = r && r.result && r.result.value;
        if (v && v.endsWith('|complete') && !v.startsWith('about:')) return v.slice(0, v.lastIndexOf('|'));
        await sleep(250);
      }
      throw new Error('a página não terminou de abrir');
    } finally {
      rest();
    }
  }

  return { getJson, evaluate, goto, close };
}

/** An Electron cookie in the shape DevTools' Storage.setCookies wants. */
function fromElectronCookie(c) {
  const out = { name: c.name, value: c.value, path: c.path || '/', secure: !!c.secure, httpOnly: !!c.httpOnly };
  // A host-only cookie is set by its URL; a domain cookie by its domain.
  if (c.hostOnly) out.url = `https://${c.domain.replace(/^\./, '')}${c.path || '/'}`;
  else out.domain = c.domain;
  if (c.expirationDate) out.expires = c.expirationDate;
  const ss = { strict: 'Strict', lax: 'Lax', no_restriction: 'None' }[c.sameSite];
  if (ss) out.sameSite = ss;
  return out;
}

/** A DevTools cookie in the shape Electron's cookies.set wants. */
function toElectronCookie(c) {
  const host = c.domain.replace(/^\./, '');
  const out = { url: `https://${host}${c.path || '/'}`, name: c.name, value: c.value, path: c.path || '/', secure: !!c.secure, httpOnly: !!c.httpOnly };
  if (c.domain.startsWith('.')) out.domain = c.domain;
  if (!c.session && c.expires > 0) out.expirationDate = c.expires;
  const ss = { Strict: 'strict', Lax: 'lax', None: 'no_restriction' }[c.sameSite];
  if (ss) out.sameSite = ss;
  return out;
}

module.exports = { findBrowser, loginWithBrowser, createPageSession, toElectronCookie, fromElectronCookie, uaMetadata };
