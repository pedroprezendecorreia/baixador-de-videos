'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, dialog, shell, Menu, powerSaveBlocker, nativeTheme } = require('electron');
const { createTools } = require('./tools.cjs');
const { createJob } = require('./job.cjs');
const Y = require('./ytdlp.cjs');

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

const SELFTEST = process.env.BAIXADOR_SELFTEST ? JSON.parse(fs.readFileSync(process.env.BAIXADOR_SELFTEST, 'utf8')) : null;
if (SELFTEST && SELFTEST.userData) app.setPath('userData', SELFTEST.userData);

let win = null;
let job = null;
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

// ---- settings --------------------------------------------------------------------------------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function loadSettings() {
  const defaults = { folder: path.join(app.getPath('videos'), 'YouTube'), format: 'best', skipExisting: true, subfolders: true, links: '' };
  try {
    return { ...defaults, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) };
  } catch {
    return defaults;
  }
}
function saveSettings(s) {
  const cur = loadSettings();
  const next = { ...cur, ...s };
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(next, null, 2));
  } catch (e) {
    log('settings: ' + e.message);
  }
  return next;
}

// ---- window ----------------------------------------------------------------------------------
function createWindow() {
  win = new BrowserWindow({
    width: 1000,
    height: 720,
    minWidth: 760,
    minHeight: 600,
    title: 'Baixador de Vídeos',
    backgroundColor: '#0F1115',
    icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
    show: !SELFTEST || !!SELFTEST.show,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('close', (e) => {
    if (SELFTEST || !job || !job.isRunning()) return;
    const answer = dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: ['Continuar baixando', 'Parar e sair'],
      defaultId: 0,
      cancelId: 0,
      title: 'Baixador de Vídeos',
      message: 'Ainda tem vídeos sendo baixados.',
      detail: 'Se sair agora, o download para. Os vídeos já prontos ficam na pasta, e na próxima vez o programa continua de onde parou.',
    });
    if (answer === 0) e.preventDefault();
    else job.stop();
  });
}

function onState(state) {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('state', state);
  // Windows taskbar: the button fills up as the videos come in.
  const c = state.counts;
  if (state.phase === 'downloading' && c.total) {
    const cur = state.current ? state.current.progress || 0 : 0;
    const finished = c.done + c.error + c.skipped + c.exists;
    win.setProgressBar(Math.min(1, (finished + cur) / c.total));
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
  lastPhase = state.phase;
}

function wire() {
  const tools = createTools({ binDir: process.env.BAIXADOR_BIN_DIR || path.join(app.getPath('userData'), 'bin'), jsRuntime: process.execPath, log });
  let extra = [];
  try {
    extra = process.env.BAIXADOR_EXTRA_ARGS ? JSON.parse(process.env.BAIXADOR_EXTRA_ARGS) : [];
  } catch {}
  job = createJob({ tools, onState: (s) => onStateHook(s), log, extraArgs: extra });

  ipcMain.handle('settings:get', () => loadSettings());
  ipcMain.handle('settings:set', (_e, s) => saveSettings(s));
  ipcMain.handle('links:split', (_e, text) => Y.splitLinks(text));
  ipcMain.handle('folder:pick', async (_e, current) => {
    const r = await dialog.showOpenDialog(win, { title: 'Escolha a pasta onde salvar os vídeos', defaultPath: current || undefined, properties: ['openDirectory', 'createDirectory'] });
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
    job.start(o).catch((e) => log('start: ' + e.message));
    return true;
  });
  ipcMain.handle('job:retry', () => {
    job.retry().catch((e) => log('retry: ' + e.message));
    return true;
  });
  ipcMain.handle('job:stop', () => job.stop());
  ipcMain.handle('job:reset', () => job.reset());
  ipcMain.handle('app:version', () => app.getVersion());
}

// ---- self test (used by the automated checks; never in normal use) ----------------------------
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
  await js(`window.__test.fill(${JSON.stringify({ links: SELFTEST.links, folder: SELFTEST.folder, format: SELFTEST.format || 'best' })})`);
  await snap('1-pronto');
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
  fs.writeFileSync(SELFTEST.out, JSON.stringify({ ...final, log: final.log, seenPhases: [...seen] }, null, 2));
  app.exit(0);
}

app.whenReady().then(() => {
  app.setAppUserModelId('io.github.pedroprezendecorreia.youtubebaixador');
  nativeTheme.themeSource = 'dark'; // dark title bar and dialogs on Windows
  wire();
  createWindow();
  if (SELFTEST) selfTest().catch((e) => {
    fs.writeFileSync(SELFTEST.out, JSON.stringify({ phase: 'selftest-crash', message: String(e && e.stack) }));
    app.exit(1);
  });
});

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});
app.on('window-all-closed', () => app.quit());
