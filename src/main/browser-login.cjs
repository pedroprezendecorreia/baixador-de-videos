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

/** Edge comes with Windows; Chrome is preferred when installed. */
function findBrowser(env = process.env, exists = fs.existsSync) {
  if (env.BAIXADOR_BROWSER) return exists(env.BAIXADOR_BROWSER) ? { exe: env.BAIXADOR_BROWSER, name: 'navegador' } : null;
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
    send: (method, params = {}) =>
      new Promise((resolve, reject) => {
        const n = ++id;
        // A closed browser may never answer: give up after a few seconds.
        const t = setTimeout(() => waiting.delete(n) && reject(new Error('timeout')), 5000);
        const done = (fn) => (v) => (clearTimeout(t), fn(v));
        waiting.set(n, { resolve: done(resolve), reject: done(reject) });
        try {
          ws.send(JSON.stringify({ id: n, method, params }));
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
 * `doneCookie.domain`. Resolves with every cookie of `domains`, or null if the user closed the
 * browser first. `extraArgs` is only for the tests (e.g. --headless).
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
        return cookies.filter((c) => domains.some((d) => matches(c, d)));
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

module.exports = { findBrowser, loginWithBrowser, toElectronCookie };
