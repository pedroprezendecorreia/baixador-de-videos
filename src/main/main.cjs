'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { app } = require('electron');

// `BaixadorDeVideos.exe --mcp`: the stdio bridge that Claude Code, Claude Desktop and Codex start.
// It runs as plain Node and talks to the open program over 127.0.0.1 (opening it if needed).
if (process.argv.includes('--mcp')) {
  const bridge = path.join(__dirname, '..', 'mcp', 'bridge.cjs').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', BAIXADOR_APP_EXE: process.execPath };
  if (!app.isPackaged) env.BAIXADOR_APP_ARGS = JSON.stringify([app.getAppPath()]);
  const child = spawn(process.execPath, [bridge], { env, stdio: 'inherit', windowsHide: true });
  child.on('exit', (code) => app.exit(code || 0));
  child.on('error', (err) => {
    process.stderr.write('baixador --mcp: ' + err.message + '\n');
    app.exit(1);
  });
} else {
  runApp();
}

function runApp() {
  // The app was called "Baixador de Vídeos" before 1.3.1. Its data (history, settings, sign-ins)
  // stays in that folder, so renaming the app loses nothing. Set before the single-instance lock.
  app.setPath('userData', path.join(app.getPath('appData'), 'Baixador de Vídeos'));
  const { BrowserWindow, ipcMain, dialog, shell, Menu, powerSaveBlocker, nativeTheme, clipboard } = require('electron');
  const { createTools } = require('./tools.cjs');
  const { createJob } = require('./job.cjs');
  const { createHistory, historyKey } = require('./history.cjs');
  const { createAccounts } = require('./accounts.cjs');
  const { createInstagram, collectionLink, ALL } = require('./instagram.cjs');
  const { startMcpServer, DEFAULT_PORT } = require('./mcp.cjs');
  const Y = require('./ytdlp.cjs');
  const L = require('./i18n.cjs');
  const { createUpdater } = require('./updater.cjs');

  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }

  const SELFTEST = process.env.BAIXADOR_SELFTEST ? JSON.parse(fs.readFileSync(process.env.BAIXADOR_SELFTEST, 'utf8')) : null;
  if (SELFTEST && SELFTEST.userData) app.setPath('userData', SELFTEST.userData);
  else if (process.env.BAIXADOR_USER_DATA) app.setPath('userData', process.env.BAIXADOR_USER_DATA); // automated checks
  const startMinimized = process.argv.includes('--minimized');

  let win = null;
  let job = null;
  let tools = null;
  let history = null;
  let accounts = null;
  let mcp = { enabled: true, running: false, url: null, port: DEFAULT_PORT, error: null, server: null };
  const mcpCalls = []; // the latest requests from the AI, newest first
  let blocker = null;
  let lastPhase = 'idle';
  // The job reports through this hook so the self test can watch the state too.
  let onStateHook = (s) => onState(s);
  const logFile = () => path.join(app.getPath('userData'), 'baixador.log');

  function log(line) {
    try {
      fs.appendFileSync(logFile(), `[${new Date().toISOString()}] ${line}\n`);
    } catch {}
  }

  // ---- settings ------------------------------------------------------------------------------
  const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
  function loadSettings() {
    const defaults = { lang: 'en', folder: path.join(app.getPath('videos'), 'Baixados'), format: 'best', skipExisting: true, subfolders: true, links: '', mcpEnabled: true, mcpPort: DEFAULT_PORT };
    try {
      // ponytail: installs from before the language choice keep Portuguese; new ones start in English.
      return { ...defaults, lang: 'pt', ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) };
    } catch {
      return defaults;
    }
  }
  function saveSettings(s) {
    const next = { ...loadSettings(), ...s };
    try {
      fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
      fs.writeFileSync(settingsFile(), JSON.stringify(next, null, 2));
    } catch (e) {
      log('settings: ' + e.message);
    }
    return next;
  }

  // ---- queue: requests from the window and from the AI run one after the other --------------
  let nextId = 1;
  const queue = []; // waiting requests
  let active = null; // the request running now
  const finished = []; // the last finished requests, newest first

  function summary(s) {
    const c = s.counts;
    return { fase: s.phase, prontos: c.done, ja_baixados: c.exists, erros: c.error, pulados: c.skipped, faltando: c.pending, total: c.total, mensagem: s.message || undefined };
  }

  function enqueue(req) {
    const st = loadSettings();
    const r = {
      id: nextId++,
      source: req.source || 'janela',
      links: req.links,
      opts: {
        links: req.links,
        folder: req.folder || st.folder,
        format: req.format || st.format || 'best',
        subfolders: req.subfolders != null ? req.subfolders : st.subfolders !== false,
        skipExisting: req.redownload ? false : req.skipExisting != null ? req.skipExisting : st.skipExisting !== false,
        limit: req.limit || 0,
      },
      at: Date.now(),
    };
    const links = Y.splitLinks(Array.isArray(r.links) ? r.links.join('\n') : r.links);
    if (!links.length) throw new Error(L.t('err.noLinks'));
    queue.push(r);
    pump();
    sendInfo();
    const position = active === r ? 0 : queue.indexOf(r) + 1;
    return {
      pedido: r.id,
      links: links.map((l) => l.label),
      pasta: r.opts.folder,
      formato: r.opts.format,
      situacao: position === 0 ? 'começou agora' : `na fila (posição ${position})`,
      dica: 'Acompanhe com a ferramenta status.',
    };
  }

  function pump() {
    if (active || job.isRunning() || !queue.length) return;
    active = queue.shift();
    const r = active;
    Promise.resolve()
      .then(() => job.start(r.opts))
      .then((s) => done(r, s))
      .catch((err) => {
        log('start: ' + err.message);
        done(r, { ...job.getState(), phase: 'error', message: err.message });
      });
  }

  function done(r, s) {
    finished.unshift({ id: r.id, source: r.source, links: r.links, folder: r.opts.folder, at: r.at, finishedAt: Date.now(), ...summary(s) });
    finished.splice(20);
    if (active === r) active = null;
    sendInfo();
    // The next request starts after a short pause, so the summary shows for a moment.
    if (queue.length) setTimeout(pump, SELFTEST ? 100 : 1500);
  }

  function queueInfo() {
    return {
      active: active ? { id: active.id, source: active.source } : null,
      waiting: queue.map((r) => ({ id: r.id, source: r.source, links: (Array.isArray(r.links) ? r.links : String(r.links).split('\n')).filter(Boolean).length })),
    };
  }

  // ---- updates: the newest release on GitHub ------------------------------------------------
  const updateDir = () => path.join(app.getPath('temp'), 'baixador-de-videos-update');
  let updater = null;
  function updates() {
    if (!updater) {
      updater = createUpdater({
        repo: 'pedroprezendecorreia/video-downloader',
        // Tests can pretend to be an older version to exercise a real update check.
        currentVersion: process.env.BAIXADOR_FAKE_VERSION || app.getVersion(),
        tmpDir: updateDir(),
        log,
      });
    }
    return updater;
  }

  // ---- what the window shows besides the job: accounts, AI connection, queue ----------------
  function info() {
    const exe = process.execPath;
    const args = app.isPackaged ? ['--mcp'] : [app.getAppPath(), '--mcp'];
    const q = (s) => (/\s/.test(s) ? `"${s}"` : s);
    return {
      version: app.getVersion(),
      platform: process.platform,
      accounts: accounts ? accounts.status() : {},
      queue: queueInfo(),
      historyCount: history ? history.count() : 0,
      mcp: {
        enabled: mcp.enabled,
        running: mcp.running,
        url: mcp.url || `http://127.0.0.1:${mcp.port}/mcp`,
        error: mcp.error,
        calls: mcpCalls.slice(0, 8),
        config: {
          claudeCode: `claude mcp add --scope user baixador -- ${[exe, ...args].map(q).join(' ')}`,
          claudeDesktop: JSON.stringify({ mcpServers: { baixador: { command: exe, args } } }, null, 2),
          codex: `[mcp_servers.baixador]\ncommand = '${exe}'\nargs = [${args.map((a) => `'${a}'`).join(', ')}]`,
        },
      },
    };
  }
  let infoTimer = null;
  function sendInfo() {
    clearTimeout(infoTimer);
    infoTimer = setTimeout(() => {
      if (win && !win.isDestroyed()) win.webContents.send('info', info());
    }, 50);
  }

  // ---- the actions the AI can use (see mcp.cjs) ---------------------------------------------
  const plainIg = (it) => ({ titulo: it.title, link: it.url, duracao_s: it.duration || undefined, ja_baixado: history.has(historyKey(it)) || undefined, obs: it.note || undefined });

  async function igNeedLogin() {
    const st = accounts.status().instagram;
    if (!st.connected) throw new Error(L.t('err.igNotConnected'));
  }

  // The Instagram user name, for the collection links (read from the site once, then kept).
  async function igUser() {
    const known = accounts.status().instagram.username;
    if (known) return known;
    const me = await accounts.instagram.me().catch(() => null);
    return (me && me.username) || null;
  }

  const api = {
    async listVideos(link, limit) {
      const groups = await job.probe(link);
      return groups.map((g) => ({
        grupo: g.title,
        total: g.items.length,
        ja_baixados: g.items.filter((it) => history.has(historyKey(it))).length,
        videos: g.items.slice(0, limit).map(plainIg),
        mais: g.items.length > limit ? g.items.length - limit : undefined,
      }));
    },
    enqueue: (req) => enqueue(req),
    status() {
      const s = job.getState();
      const errors = [];
      for (const g of s.groups) for (const it of g.items) if (it.status === 'error') errors.push({ titulo: it.title, link: it.url, motivo: it.note });
      for (const r of s.listing || []) if (r.status === 'error') errors.push({ link: r.link, motivo: r.error });
      return {
        agora: active ? { pedido: active.id, origem: active.source } : null,
        ...summary(s),
        pasta: s.folder || undefined,
        baixando: s.current ? { titulo: s.current.title, progresso: Math.round((s.current.progress || 0) * 100) + '%' } : undefined,
        erros: errors.slice(0, 20),
        fila: queueInfo().waiting.map((w) => ({ pedido: w.id, origem: w.source, links: w.links })),
        ultimos_pedidos: finished.slice(0, 5).map((f) => ({ pedido: f.id, origem: f.source, fase: f.fase, prontos: f.prontos, ja_baixados: f.ja_baixados, erros: f.erros, pasta: f.folder })),
      };
    },
    stop(clearQueue) {
      const dropped = clearQueue ? queue.splice(0).length : 0;
      const was = job.isRunning();
      job.stop();
      sendInfo();
      return { parado: was, pedidos_cancelados: dropped };
    },
    async igCollections() {
      await igNeedLogin();
      const user = await igUser();
      const list = await accounts.instagram.collections();
      return list.map((c) => ({ nome: c.name, id: c.id, itens: c.count, link: collectionLink(user, c) }));
    },
    async igCollectionLink(name) {
      await igNeedLogin();
      const user = await igUser();
      const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
      const n = norm(name);
      if (['todos', 'todos os salvos', 'all', 'all saved', 'todos los guardados', ALL.toLowerCase()].includes(n)) return collectionLink(user, { id: ALL });
      const list = await accounts.instagram.collections();
      const c = list.find((x) => x.id === name) || list.find((x) => norm(x.name) === n) || list.find((x) => norm(x.name).includes(n));
      if (!c) throw new Error(L.t('err.noCollection', { name, list: list.map((x) => x.name).join(', ') }));
      return collectionLink(user, c);
    },
    history: (query, limit) => history.list({ query, limit }).map((e) => ({ titulo: e.title, link: e.url, arquivo: e.file || undefined, grupo: e.group || undefined, quando: e.at })),
  };

  function onMcpCall(name, args, out) {
    let d = '';
    if (out && out.erro) d = 'erro: ' + out.erro;
    else if (name === 'baixar' || name === 'instagram_baixar_colecao') d = `pedido ${out.pedido} · ${(out.links || []).join(', ')} · ${out.situacao}`;
    else if (name === 'instagram_colecoes' && Array.isArray(out)) d = `${out.length} coleções`;
    else if (name === 'listar_videos' && Array.isArray(out)) d = out.map((g) => `${g.grupo}: ${g.total}`).join(', ');
    else if (name === 'status' && out) d = out.total ? `${out.prontos} de ${out.total} prontos` : out.fase;
    else if (name === 'historico' && Array.isArray(out)) d = `${out.length} itens`;
    else if (name === 'parar') d = out && out.parado ? 'parou' : 'nada para parar';
    mcpCalls.unshift({ at: Date.now(), name, detail: d });
    mcpCalls.splice(30);
    log(`IA: ${name} ${JSON.stringify(args || {})} → ${d}`);
    sendInfo();
  }

  async function setMcp(enabled) {
    mcp.enabled = enabled;
    if (mcp.server) {
      await mcp.server.close().catch(() => {});
      mcp.server = null;
      mcp.running = false;
    }
    mcp.error = null;
    if (enabled) {
      try {
        mcp.server = await startMcpServer({ api, port: mcp.port, version: app.getVersion(), log, onCall: onMcpCall });
        mcp.running = true;
        mcp.url = mcp.server.url;
      } catch (err) {
        mcp.error = err.code === 'EADDRINUSE' ? L.t('ai.portBusy', { port: mcp.port }) : err.message;
        log('mcp: ' + err.message);
      }
    }
    sendInfo();
  }

  // ---- window --------------------------------------------------------------------------------
  function createWindow() {
    win = new BrowserWindow({
      width: 1040,
      height: 760,
      minWidth: 800,
      minHeight: 620,
      title: L.t('app.name'),
      backgroundColor: '#0F1115',
      icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
      show: !!(SELFTEST && SELFTEST.show),
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    // A Mac needs the app and Edit menus, or copy, paste and Quit stop working.
    Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]) : null);
    win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
    win.once('ready-to-show', () => {
      if (SELFTEST) return;
      if (startMinimized) win.showInactive(), win.minimize();
      else win.show();
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https:\/\//.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    win.on('close', (e) => {
      if (SELFTEST || !job || !job.isRunning()) return;
      const answer = dialog.showMessageBoxSync(win, {
        type: 'question',
        buttons: [L.t('quit.continue'), L.t('quit.stop')],
        defaultId: 0,
        cancelId: 0,
        title: L.t('app.name'),
        message: L.t('quit.message'),
        detail: L.t('quit.detail'),
      });
      if (answer === 0) e.preventDefault();
      else {
        queue.splice(0);
        job.stop();
      }
    });
  }

  function onState(state) {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('state', state);
    // Windows taskbar: the button fills up as the videos come in.
    const c = state.counts;
    if (state.phase === 'downloading' && c.total) {
      const cur = state.current ? state.current.progress || 0 : 0;
      const fin = c.done + c.error + c.skipped + c.exists;
      win.setProgressBar(Math.min(1, (fin + cur) / c.total));
    } else if (state.phase === 'preparing' || state.phase === 'listing') {
      win.setProgressBar(2); // indeterminate
    } else {
      win.setProgressBar(-1);
    }
    const busy = ['preparing', 'listing', 'downloading'].includes(state.phase);
    if (busy && blocker == null) blocker = powerSaveBlocker.start('prevent-app-suspension');
    if (!busy && blocker != null) {
      powerSaveBlocker.stop(blocker);
      blocker = null;
    }
    if (lastPhase !== state.phase && (state.phase === 'done' || state.phase === 'error') && !win.isFocused()) win.flashFrame(true);
    if (lastPhase !== state.phase) sendInfo();
    lastPhase = state.phase;
  }

  function fakeInstagram() {
    // Only for the automated checks: a pretend account with fixed answers.
    const f = SELFTEST.fakeInstagram;
    const ig = createInstagram({
      getJson: async (url) => {
        const u = new URL(url);
        for (const [k, v] of Object.entries(f.responses)) if ((u.pathname + u.search).startsWith(k)) return v;
        return { status: 'fail', message: 'not found ' + u.pathname };
      },
      getUserId: async () => '1',
      pause: [0, 0],
      log,
    });
    return ig;
  }

  function wire() {
    tools = createTools({ binDir: process.env.BAIXADOR_BIN_DIR || path.join(app.getPath('userData'), 'bin'), jsRuntime: process.execPath, log });
    history = createHistory(path.join(app.getPath('userData'), 'historico.jsonl'));
    accounts = createAccounts({ parent: () => win, log, onChange: sendInfo, fake: SELFTEST && SELFTEST.fakeInstagram ? fakeInstagram() : null });
    let extra = [];
    try {
      extra = process.env.BAIXADOR_EXTRA_ARGS ? JSON.parse(process.env.BAIXADOR_EXTRA_ARGS) : [];
    } catch {}
    job = createJob({
      tools,
      history,
      resolvers: [(link, o) => accounts.instagram.resolve(link, o)],
      cookiesFor: () => accounts.youtubeCookiesFile(),
      onState: (s) => onStateHook(s),
      log,
      extraArgs: extra,
      confirmSpace: async (est) => {
        if (SELFTEST && SELFTEST.confirmSpace != null) return !!SELFTEST.confirmSpace;
        const gb = (n) => (n / 1024 ** 3).toLocaleString(L.LANGS.find((x) => x.code === L.getLang()).locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' GB';
        if (win && win.isMinimized()) win.restore();
        if (win) win.show();
        const r = await dialog.showMessageBox(win, {
          type: 'warning',
          buttons: [L.t('space.continue'), L.t('space.cancel')],
          defaultId: 1,
          cancelId: 1,
          title: L.t('space.title'),
          message: L.t('space.title'),
          detail: L.t('space.detail', { need: gb(est.remaining), free: gb(est.free) }),
        });
        return r.response === 0;
      },
    });

    ipcMain.handle('settings:get', () => loadSettings());
    ipcMain.handle('settings:set', (_e, s) => saveSettings(s));
    ipcMain.handle('links:split', (_e, text) => Y.splitLinks(text));
    ipcMain.handle('folder:pick', async (_e, current) => {
      const r = await dialog.showOpenDialog(win, { title: L.t('pick.title'), defaultPath: current || undefined, properties: ['openDirectory', 'createDirectory'] });
      return r.canceled ? null : r.filePaths[0];
    });
    ipcMain.handle('folder:open', async (_e, p) => {
      if (!p) return;
      fs.mkdirSync(p, { recursive: true });
      const err = await shell.openPath(p);
      if (err) log('open folder: ' + err);
    });
    ipcMain.handle('file:show', (_e, p) => p && shell.showItemInFolder(p));
    ipcMain.handle('log:open', () => shell.openPath(logFile()));
    ipcMain.handle('job:state', () => job.getState());
    ipcMain.handle('job:start', (_e, o) => {
      saveSettings({ folder: o.folder, format: o.format, skipExisting: o.skipExisting, subfolders: o.subfolders, links: o.links });
      try {
        enqueue({ ...o, source: 'janela' });
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    });
    ipcMain.handle('job:retry', () => {
      if (job.isRunning()) return false;
      job.retry().catch((e) => log('retry: ' + e.message));
      return true;
    });
    ipcMain.handle('job:stop', () => {
      job.stop();
      return true;
    });
    ipcMain.handle('job:reset', () => job.reset());
    // "Começar do zero": the lists of the last run, with their files sent to the Recycle Bin and
    // forgotten by the history, then downloaded again from the start.
    ipcMain.handle('job:fromScratch', async () => {
      const s = job.getState();
      const o = job.lastOptions();
      if (job.isRunning() || !o || !s.groups.length) return { ok: false };
      const n = s.groups.reduce((a, g) => a + g.items.length, 0);
      const names = s.groups.map((g) => g.title).join(', ');
      const r = await dialog.showMessageBox(win, {
        type: 'warning',
        buttons: [L.t('scratch.ok'), L.t('scratch.cancel')],
        defaultId: 1,
        cancelId: 1,
        title: L.t('scratch.title'),
        message: L.t('scratch.message', { names }),
        detail: L.t('scratch.detail', { n }),
      });
      if (r.response !== 0) return { ok: false };
      const out = await job.forget((p) => shell.trashItem(p));
      sendInfo();
      job.reset();
      enqueue({ links: o.links, folder: o.folder, format: o.format, skipExisting: o.skipExisting, subfolders: o.subfolders, source: 'janela' });
      return { ok: true, ...out };
    });
    ipcMain.handle('app:version', () => app.getVersion());
    ipcMain.handle('i18n:get', () => ({ lang: L.getLang(), langs: L.LANGS, dict: L.dict() }));
    ipcMain.handle('lang:set', (_e, code) => {
      saveSettings({ lang: L.setLang(code) });
      if (win) win.setTitle(L.t('app.name'));
      return true;
    });

    // Updates from GitHub releases, like Music Tag Player.
    ipcMain.handle('update:check', () => updates().check());
    ipcMain.handle('update:download', () => updates().download((f) => win && !win.isDestroyed() && win.webContents.send('update-progress', f)));
    ipcMain.handle('update:install', (_e, file) => {
      if (!app.isPackaged || process.platform !== 'win32') throw new Error(L.t('upd.onlyInstalled'));
      if (path.dirname(path.resolve(file)) !== path.resolve(updateDir())) throw new Error('Not allowed');
      if (job.isRunning()) job.stop();
      updates().install(file);
      // Give the installer a moment to start before this app closes so it can replace it.
      setTimeout(() => app.exit(0), 800);
      return true;
    });
    ipcMain.handle('app:info', () => info());

    ipcMain.handle('account:login', (_e, site) => accounts.login(site));
    ipcMain.handle('account:logout', async (_e, site) => {
      const label = site === 'instagram' ? 'Instagram' : 'YouTube';
      const r = await dialog.showMessageBox(win, {
        type: 'question',
        buttons: [L.t('logout.keep'), L.t('logout.do')],
        defaultId: 0,
        cancelId: 0,
        title: L.t('app.name'),
        message: L.t('logout.message', { site: label }),
        detail: L.t(site === 'instagram' ? 'logout.ig' : 'logout.yt'),
      });
      if (r.response === 1) await accounts.logout(site);
      return accounts.status();
    });
    ipcMain.handle('ig:collections', async () => {
      try {
        const user = await igUser();
        const list = await accounts.instagram.collections();
        return { ok: true, user, items: list.map((c) => ({ ...c, link: collectionLink(user, c) })) };
      } catch (err) {
        log('coleções: ' + err.message);
        if (err.code === 'login') accounts.refreshAll().catch(() => {});
        return { ok: false, error: err.message };
      }
    });
    ipcMain.handle('history:list', (_e, q) => ({ total: history.count(), items: history.list({ query: q || '', limit: 300 }) }));
    ipcMain.handle('history:remove', (_e, key) => {
      history.remove(key);
      sendInfo();
      return true;
    });
    ipcMain.handle('history:clear', async () => {
      const r = await dialog.showMessageBox(win, {
        type: 'warning',
        buttons: [L.t('hisclear.cancel'), L.t('hisclear.ok')],
        defaultId: 0,
        cancelId: 0,
        title: L.t('app.name'),
        message: L.t('hisclear.message'),
        detail: L.t('hisclear.detail'),
      });
      if (r.response !== 1) return false;
      history.clear();
      sendInfo();
      return true;
    });
    ipcMain.handle('mcp:set', async (_e, enabled) => {
      saveSettings({ mcpEnabled: !!enabled });
      await setMcp(!!enabled);
      return info().mcp;
    });
    ipcMain.handle('clipboard:write', (_e, text) => {
      clipboard.writeText(String(text || ''));
      return true;
    });
  }

  // ---- self test (used by the automated checks; never in normal use) --------------------------
  async function selfTest() {
    const shots = SELFTEST.screenshots;
    if (shots) fs.mkdirSync(shots, { recursive: true });
    const snap = async (name) => {
      if (!shots) return;
      await new Promise((r) => setTimeout(r, 400));
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(shots, name + '.png'), img.toPNG());
    };
    const js = (code) => win.webContents.executeJavaScript(code);
    await new Promise((r) => win.webContents.once('did-finish-load', r));
    await new Promise((r) => setTimeout(r, 300));
    await js(`window.__test.fill(${JSON.stringify({ links: SELFTEST.links, folder: SELFTEST.folder, format: SELFTEST.format || 'best' })})`);
    await snap('1-pronto');
    for (const [name, code] of SELFTEST.extraShots || []) {
      await js(code);
      await snap(name);
      await js('window.__test.closeModals()');
    }
    if (SELFTEST.onlyShots) {
      fs.writeFileSync(SELFTEST.out, JSON.stringify({ phase: 'shots' }));
      app.exit(0);
      return;
    }
    const seen = new Set();
    const done = new Promise((resolve) => {
      const prev = onStateHook;
      onStateHook = (s) => {
        prev(s);
        if (!seen.has(s.phase)) {
          seen.add(s.phase);
          if (s.phase === 'listing') setTimeout(() => snap('2-lendo').catch(() => {}), 50);
        }
        if (s.phase === 'downloading' && s.current && s.current.progress > 0.2 && !seen.has('dl-shot')) {
          seen.add('dl-shot');
          snap('3-baixando').catch(() => {});
        }
        if (['done', 'error', 'stopped'].includes(s.phase)) resolve(s);
      };
    });
    if (SELFTEST.limit) await js(`window.__test.limit = ${Number(SELFTEST.limit)}`);
    await js('window.__test.start()');
    const timeout = new Promise((r) => setTimeout(() => r('timeout'), (SELFTEST.timeoutSec || 600) * 1000));
    let final = await Promise.race([done, timeout]);
    if (final === 'timeout') final = { ...job.getState(), phase: 'timeout' };
    await snap('4-fim');
    fs.writeFileSync(SELFTEST.out, JSON.stringify({ ...final, log: final.log, seenPhases: [...seen], history: history.list({ limit: 50 }) }, null, 2));
    app.exit(0);
  }

  app.whenReady().then(async () => {
    if (process.platform === 'win32') app.setAppUserModelId('io.github.pedroprezendecorreia.youtubebaixador');
    nativeTheme.themeSource = 'dark'; // dark title bar and dialogs on Windows
    const st = loadSettings();
    L.setLang(st.lang);
    wire();
    createWindow();
    mcp.port = Number(process.env.BAIXADOR_MCP_PORT || st.mcpPort || DEFAULT_PORT);
    if (!SELFTEST || SELFTEST.mcp) await setMcp(st.mcpEnabled !== false);
    else mcp.enabled = false;
    accounts.refreshAll().catch((e) => log('contas: ' + e.message));
    if (SELFTEST)
      selfTest().catch((e) => {
        fs.writeFileSync(SELFTEST.out, JSON.stringify({ phase: 'selftest-crash', message: String(e && e.stack) }));
        app.exit(1);
      });
  });

  app.on('second-instance', (_e, argv) => {
    // The AI bridge opens the program minimized; it should not jump in front of the user then.
    if (!win || argv.includes('--minimized')) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => accounts && accounts.shutdown());
}
