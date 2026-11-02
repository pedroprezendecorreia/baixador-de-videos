'use strict';
// Connected accounts. Each lives in its own browser session inside the program (the user signs
// in on the real site; the password never passes through the program) and is used ONLY to list:
// Instagram saved collections, and private YouTube playlists. Downloads never use them.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { BrowserWindow, session } = require('electron');
const { createInstagram } = require('./instagram.cjs');

const SITES = {
  instagram: { partition: 'persist:instagram', login: 'https://www.instagram.com/accounts/login/', domain: 'instagram.com', loggedCookie: 'sessionid', title: 'Conectar Instagram' },
  youtube: { partition: 'persist:youtube', login: 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F', domain: 'youtube.com', loggedCookie: 'SAPISID', title: 'Conectar YouTube' },
};
// A normal desktop browser, so the sites show their usual login page.
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

function createAccounts({ parent = () => null, log = () => {}, onChange = () => {}, fake = null }) {
  const ses = (site) => session.fromPartition(SITES[site].partition);
  const info = { instagram: { connected: false, username: null }, youtube: { connected: false, username: null } };

  async function cookie(site, name) {
    const list = await ses(site).cookies.get({ domain: SITES[site].domain });
    const c = list.find((x) => x.name === name);
    return c ? c.value : null;
  }

  async function getJson(url, headers) {
    const res = await ses('instagram').fetch(url, { headers: { ...headers, 'User-Agent': UA }, credentials: 'include', redirect: 'follow' });
    const text = await res.text();
    if (res.status === 401 || res.status === 403) {
      let d = {};
      try {
        d = JSON.parse(text);
      } catch {}
      return { status: 'fail', message: d.message || 'login_required', require_login: true };
    }
    if (res.status === 429) throw new Error('O Instagram pediu uma pausa. Tente de novo em alguns minutos.');
    try {
      return JSON.parse(text);
    } catch {
      // An HTML page instead of data means the session ended.
      return { status: 'fail', message: 'login_required', require_login: true };
    }
  }

  const instagram = fake
    ? fake
    : createInstagram({
        getJson,
        getCsrf: () => cookie('instagram', 'csrftoken'),
        getUserId: () => cookie('instagram', 'ds_user_id'),
        log,
      });

  async function refresh(site) {
    if (fake && site === 'instagram') {
      info.instagram = { connected: true, username: 'teste' };
      return info.instagram;
    }
    const logged = !!(await cookie(site, SITES[site].loggedCookie));
    if (!logged) info[site] = { connected: false, username: null };
    else if (site === 'instagram') {
      const me = await instagram.me().catch(() => null);
      info.instagram = me ? { connected: true, username: me.username } : { connected: false, username: null };
    } else info[site] = { connected: true, username: null };
    return info[site];
  }

  async function refreshAll() {
    for (const s of Object.keys(SITES)) await refresh(s).catch((e) => log(`conta ${s}: ${e.message}`));
    onChange(status());
  }

  function status() {
    return JSON.parse(JSON.stringify(info));
  }

  /** Opens the site's own login page; resolves when signed in (window closes by itself) or closed. */
  function login(site) {
    const cfg = SITES[site];
    return new Promise((resolve) => {
      const w = new BrowserWindow({
        width: 520,
        height: 760,
        parent: parent() || undefined,
        modal: false,
        title: `${cfg.title} · Baixador de Vídeos`,
        backgroundColor: '#0F1115',
        autoHideMenuBar: true,
        webPreferences: { partition: cfg.partition, sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      w.webContents.setUserAgent(UA);
      w.webContents.setWindowOpenHandler(({ url }) => {
        w.loadURL(url);
        return { action: 'deny' };
      });
      let finished = false;
      const check = async () => {
        if (finished) return;
        const val = await cookie(site, cfg.loggedCookie).catch(() => null);
        if (!val) return;
        finished = true;
        clearInterval(timer);
        await refresh(site).catch(() => {});
        onChange(status());
        setTimeout(() => !w.isDestroyed() && w.close(), 600);
        resolve(status()[site]);
      };
      const timer = setInterval(check, 1000);
      w.on('closed', async () => {
        clearInterval(timer);
        if (!finished) {
          await refresh(site).catch(() => {});
          onChange(status());
          resolve(status()[site]);
        }
      });
      w.loadURL(cfg.login);
    });
  }

  async function logout(site) {
    await ses(site).clearStorageData();
    info[site] = { connected: false, username: null };
    onChange(status());
  }

  /** A cookies.txt (Netscape format) of the YouTube session, only to LIST a private playlist. */
  async function youtubeCookiesFile() {
    if (!info.youtube.connected && !(await cookie('youtube', SITES.youtube.loggedCookie))) return null;
    const all = [...(await ses('youtube').cookies.get({ domain: 'youtube.com' })), ...(await ses('youtube').cookies.get({ domain: 'google.com' }))];
    if (!all.length) return null;
    const lines = ['# Netscape HTTP Cookie File'];
    for (const c of all) {
      const domain = c.domain.startsWith('.') || !c.hostOnly ? (c.domain.startsWith('.') ? c.domain : '.' + c.domain) : c.domain;
      lines.push([domain, domain.startsWith('.') ? 'TRUE' : 'FALSE', c.path || '/', c.secure ? 'TRUE' : 'FALSE', Math.round(c.expirationDate || 0), c.name, c.value].join('\t'));
    }
    const file = path.join(os.tmpdir(), `baixador-yt-${process.pid}-${Date.now()}.txt`);
    fs.writeFileSync(file, lines.join('\n') + '\n', { mode: 0o600 });
    return file;
  }

  return { instagram, refreshAll, status, login, logout, youtubeCookiesFile };
}

module.exports = { createAccounts, SITES };
