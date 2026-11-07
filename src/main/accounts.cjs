'use strict';
// Connected accounts. Each lives in its own browser session inside the program (the user signs
// in on the real site; the password never passes through the program) and is used ONLY to list:
// Instagram saved collections, and private YouTube playlists. Downloads never use them.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { BrowserWindow, session, dialog, app } = require('electron');
const B = require('./browser-login.cjs');
const { createInstagram, findUsernameJs, SAVED_LINKS_JS } = require('./instagram.cjs');

const SITES = {
  instagram: { partition: 'persist:instagram', login: 'https://www.instagram.com/accounts/login/', domain: 'instagram.com', loggedCookie: 'sessionid', title: 'Conectar Instagram', label: 'Instagram', domains: ['instagram.com'] },
  youtube: { partition: 'persist:youtube', login: 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F', domain: 'youtube.com', loggedCookie: 'SAPISID', title: 'Conectar YouTube', label: 'YouTube', domains: ['youtube.com', 'google.com'] },
};
// The browser inside the program, presented as the plain Chrome it is: the Chrome version must
// match what the page can see in its client hints, or Meta and Google treat the login as suspect.
function browserUA() {
  const major = String(process.versions.chrome || '').split('.')[0] || '140';
  const platform = process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

function createAccounts({ parent = () => null, log = () => {}, onChange = () => {}, fake = null }) {
  const UA = browserUA();
  const ses = (site) => {
    const sp = session.fromPartition(SITES[site].partition);
    if (!sp.__uaSet) {
      sp.setUserAgent(UA);
      sp.__uaSet = true;
    }
    return sp;
  };
  const info = { instagram: { connected: false, username: null }, youtube: { connected: false, username: null } };

  async function cookie(site, name) {
    const list = await ses(site).cookies.get({ domain: SITES[site].domain });
    const c = list.find((x) => x.name === name);
    return c ? c.value : null;
  }

  // How the user signed in to each site with the real browser (exe + its user agent), so the
  // lists are read through that same browser, as the site expects.
  const viaFile = (site) => path.join(app.getPath('userData'), 'navegador', site + '.json');
  const profileDir = (site) => path.join(app.getPath('userData'), 'navegador', site);
  function via(site) {
    try {
      const v = JSON.parse(fs.readFileSync(viaFile(site), 'utf8'));
      if (v && v.exe && fs.existsSync(v.exe)) return v;
    } catch {}
    // Signed in with version 1.1.2, which did not record the browser yet.
    const b = fs.existsSync(path.join(profileDir(site), 'Default')) ? B.findBrowser() : null;
    return b ? { exe: b.exe, userAgent: null } : null;
  }
  let igPage = null;
  function igPageSession() {
    const v = via('instagram');
    if (!v) return null;
    if (!igPage)
      igPage = B.createPageSession({
        exe: v.exe,
        profileDir: profileDir('instagram'),
        origin: 'https://www.instagram.com',
        userAgent: v.userAgent,
        doneCookie: SITES.instagram.loggedCookie,
        // If the browser profile lost the login, use the cookies the program kept from it.
        seedCookies: async () => (await ses('instagram').cookies.get({})).filter((c) => /(^|\.)instagram\.com$/.test(c.domain)).map(B.fromElectronCookie),
        csrf: { cookie: 'csrftoken', header: 'X-CSRFToken' },
        log,
      });
    return igPage;
  }

  function interpret(status, text, url, finalUrl) {
    const short = (u) => String(u || '').replace(/^https:\/\/www\.instagram\.com/, '').split('?')[0];
    let d = null;
    try {
      d = JSON.parse(text);
    } catch {}
    // Anything but data is logged, so the reason for a refusal can be seen.
    if (status !== 200 || !d || d.status === 'fail')
      log(`instagram ${status} ${short(url)}${finalUrl && short(finalUrl) !== short(url) ? ` -> ${short(finalUrl)}` : ''}: ${String(text).replace(/\s+/g, ' ').slice(0, 300)}`);
    if (status === 429) throw new Error('O Instagram pediu uma pausa. Tente de novo em alguns minutos.');
    // An address Instagram retired answers with its "page not found".
    if (status === 404) return { status: 'fail', message: 'not_found', gone: true };
    if (status === 401 || status === 403) return { status: 'fail', message: (d && d.message) || 'login_required', require_login: (d && d.require_login) !== false };
    // An HTML page instead of data means the session ended.
    return d || { status: 'fail', message: 'login_required', require_login: true };
  }

  async function getJson(url, headers) {
    const page = igPageSession();
    if (page) {
      const r = await page.getJson(url, headers);
      return interpret(r.status, r.text, url, r.url);
    }
    // Without the browser: the program's own session, with the cookies sent explicitly.
    const jar = await ses('instagram').cookies.get({ url });
    const res = await ses('instagram').fetch(url, { headers: { ...headers, 'User-Agent': UA, Cookie: jar.map((c) => `${c.name}=${c.value}`).join('; ') }, redirect: 'follow' });
    return interpret(res.status, await res.text(), url, res.url);
  }

  // The signed-in user's name, read from the site in the login's browser and kept in the
  // browser record, so the site is not asked again at each start.
  async function igUsername() {
    const v = via('instagram');
    if (v && v.username) return v.username;
    const page = igPageSession();
    if (!page) return null;
    const id = await cookie('instagram', 'ds_user_id');
    const name = await page.evaluate(findUsernameJs(id));
    log(`instagram usuário: ${name || 'não encontrado'}`);
    if (name && v) {
      try {
        fs.writeFileSync(viaFile('instagram'), JSON.stringify({ ...v, username: name }, null, 2));
      } catch {}
    }
    return name;
  }

  /** The links on the user's "Salvos" page, read in the login's browser (without a window). */
  async function igSavedPage(username) {
    const page = igPageSession();
    if (!page) throw new Error('Conecte o Instagram pelo Chrome ou Edge para ler as coleções.');
    const at = await page.goto(`https://www.instagram.com/${encodeURIComponent(username)}/saved/`);
    if (/\/accounts\/login|\/challenge\//.test(at)) throw Object.assign(new Error('O Instagram pediu para entrar de novo. Clique em Conectar Instagram.'), { code: 'login' });
    const r = await page.evaluate(SAVED_LINKS_JS, 90000);
    log(`instagram salvos: ${String(r.url).replace(/^https:\/\/www\.instagram\.com/, '')} · ${r.links.length} links · "${r.title}"`);
    if (/\/accounts\/login/.test(r.url)) throw Object.assign(new Error('O Instagram pediu para entrar de novo. Clique em Conectar Instagram.'), { code: 'login' });
    return r.links;
  }

  const instagram = fake
    ? fake
    : createInstagram({
        getJson,
        getCsrf: () => cookie('instagram', 'csrftoken'),
        getUserId: () => cookie('instagram', 'ds_user_id'),
        getUsername: () => igUsername(),
        readSavedPage: (u) => igSavedPage(u),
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
  /**
   * Signs in with the computer's own browser (Edge or Chrome) when there is one: Instagram and
   * Google often stall a login inside an app window. Falls back to the program's own window.
   */
  async function login(site) {
    const cfg = SITES[site];
    const browser = B.findBrowser();
    if (browser) {
      const r = await dialog.showMessageBox(parent() || undefined, {
        type: 'info',
        buttons: [`Abrir o ${browser.name}`, 'Cancelar', 'Usar a janela do programa'],
        defaultId: 0,
        cancelId: 1,
        title: cfg.title,
        message: `Entre no ${cfg.label} pelo ${browser.name}`,
        detail: `Vai abrir uma janela do ${browser.name} separada da sua (sem seus favoritos nem outras contas), só para você entrar no ${cfg.label}. Assim que entrar, ela fecha sozinha e o programa passa a ver ${site === 'instagram' ? 'as suas coleções' : 'as suas playlists privadas'}.`,
      });
      if (r.response === 1) return status()[site];
      if (r.response === 0) return loginInBrowser(site, browser);
    }
    return loginInWindow(site);
  }

  async function loginInBrowser(site, browser) {
    const cfg = SITES[site];
    try {
      if (site === 'instagram' && igPage) {
        igPage.close();
        igPage = null;
      }
      const got = await B.loginWithBrowser({
        exe: browser.exe,
        profileDir: profileDir(site),
        url: cfg.login,
        domains: cfg.domains,
        doneCookie: { domain: cfg.domain, name: cfg.loggedCookie },
        log,
      });
      const cookies = got && got.cookies;
      if (cookies) {
        fs.writeFileSync(viaFile(site), JSON.stringify({ exe: browser.exe, name: browser.name, userAgent: got.userAgent, at: new Date().toISOString() }, null, 2));
        if (got.userAgent) ses(site).setUserAgent(got.userAgent);
        let n = 0;
        for (const c of cookies) {
          try {
            await ses(site).cookies.set(B.toElectronCookie(c));
            n++;
          } catch (e) {
            log(`cookie ${c.name}: ${e.message}`);
          }
        }
        await ses(site).cookies.flushStore().catch(() => {});
        log(`login ${site} pelo ${browser.name}: ${n} cookies`);
      } else log(`login ${site} pelo ${browser.name}: fechado sem entrar`);
    } catch (err) {
      log(`login ${site} pelo navegador: ${err.message}`);
      await dialog.showMessageBox(parent() || undefined, { type: 'warning', title: cfg.title, message: `Não deu para abrir o ${browser.name}`, detail: err.message + '\n\nVou abrir a janela de login do próprio programa.' });
      return loginInWindow(site);
    }
    await refresh(site).catch(() => {});
    onChange(status());
    return status()[site];
  }

  function loginInWindow(site) {
    const cfg = SITES[site];
    return new Promise((resolve) => {
      const w = new BrowserWindow({
        width: 1000,
        height: 820,
        minWidth: 480,
        minHeight: 600,
        parent: parent() || undefined,
        modal: false,
        title: `${cfg.title} · Baixador de Vídeos`,
        backgroundColor: '#FFFFFF',
        autoHideMenuBar: true,
        webPreferences: { session: ses(site), contextIsolation: true, nodeIntegration: false },
      });
      w.webContents.setUserAgent(UA);
      w.on('page-title-updated', (e) => e.preventDefault());
      // There is no menu, so F5 reloads and Alt+← goes back if a page gets stuck.
      w.webContents.on('before-input-event', (e, i) => {
        if (i.type !== 'keyDown') return;
        if (i.key === 'F5') w.webContents.reload();
        else if (i.alt && i.key === 'ArrowLeft' && w.webContents.navigationHistory.canGoBack()) w.webContents.navigationHistory.goBack();
      });
      // Login pages sometimes open a second window (security checks, "continue with…") and talk
      // back to the first one; they must open as real windows of the same session for that to work.
      w.webContents.setWindowOpenHandler(() => ({
        action: 'allow',
        overrideBrowserWindowOptions: { width: 600, height: 760, parent: w, autoHideMenuBar: true, backgroundColor: '#FFFFFF', webPreferences: { session: ses(site), contextIsolation: true, nodeIntegration: false } },
      }));
      w.webContents.on('did-create-window', (child) => child.webContents.setUserAgent(UA));
      w.webContents.on('did-navigate', (_e, url) => log(`login ${site}: ${url.split('?')[0]}`));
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
    if (site === 'instagram' && igPage) {
      igPage.close();
      igPage = null;
    }
    await ses(site).clearStorageData();
    fs.rmSync(viaFile(site), { force: true });
    fs.rmSync(profileDir(site), { recursive: true, force: true });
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

  function shutdown() {
    if (igPage) igPage.close();
  }

  return { instagram, refreshAll, status, login, logout, youtubeCookiesFile, shutdown };
}

module.exports = { createAccounts, SITES };
