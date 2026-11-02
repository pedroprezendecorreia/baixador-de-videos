'use strict';
// One download run: get the tools ready, list the videos behind every link, then download them
// group by group. Keeps a state object that the window draws; free of Electron so tests can drive it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Y = require('./ytdlp.cjs');
const { historyKey } = require('./history.cjs');

const LOG_LINES = 500;

function emptyState() {
  return {
    phase: 'idle', // idle | preparing | listing | downloading | done | stopped | error
    message: '',
    tools: { label: '', progress: null, version: '' },
    folder: '',
    format: 'best',
    listing: [],
    groups: [],
    current: null,
    counts: { total: 0, done: 0, error: 0, skipped: 0, exists: 0, pending: 0 },
    bytes: 0,
    speed: null,
    eta: null,
    startedAt: null,
    finishedAt: null,
    log: [],
  };
}

/**
 * resolvers: functions (link, { onFound }) → a group, or null when the link is not theirs
 *   (Instagram saved collections are listed this way, with the account).
 * cookiesFor(link): a cookies file to LIST a private YouTube playlist, or null. Downloads never
 *   use cookies: every video is fetched without the account.
 * history: remembers everything downloaded (see history.cjs).
 */
function createJob({ tools, history = null, resolvers = [], cookiesFor = async () => null, onState = () => {}, log = () => {}, extraArgs = [], retryWaitMs = 60000 }) {
  let state = emptyState();
  let child = null;
  let stopping = false;
  let running = false;
  let timer = null;
  let toolsInfo = null;
  let opts = null;
  let runStarted = 0;
  let runFinished = 0;
  let waitCancel = null;

  function emitNow() {
    clearTimeout(timer);
    timer = null;
    recount();
    onState(state);
  }
  function emit() {
    if (!timer) timer = setTimeout(emitNow, 150);
  }

  function addLog(line) {
    state.log.push(line);
    if (state.log.length > LOG_LINES) state.log.splice(0, state.log.length - LOG_LINES);
    log(line);
  }

  function recount() {
    const c = { total: 0, done: 0, error: 0, skipped: 0, exists: 0, pending: 0 };
    let bytes = 0;
    for (const g of state.groups) {
      for (const it of g.items) {
        c.total++;
        if (it.status === 'done') c.done++;
        else if (it.status === 'error') c.error++;
        else if (it.status === 'skipped') c.skipped++;
        else if (it.status === 'exists') c.exists++;
        else c.pending++;
        if (it.status === 'done' && it.size) bytes += it.size;
      }
    }
    state.counts = c;
    state.bytes = bytes;
  }

  function setPhase(phase, message = '') {
    state.phase = phase;
    state.message = message;
    emitNow();
  }

  function onSpawn(c) {
    child = c;
  }

  async function prepare() {
    setPhase('preparing');
    toolsInfo = await tools.ensure((s) => {
      state.tools = { ...state.tools, label: s.label, progress: s.progress };
      emit();
    });
    state.tools.version = toolsInfo.version;
    addLog(`yt-dlp ${toolsInfo.version}`);
  }

  async function list(links) {
    setPhase('listing');
    state.listing = links.map((l) => ({ link: l.url, label: l.label, status: 'wait', found: 0, error: '' }));
    emitNow();
    const groups = [];
    for (const row of state.listing) {
      if (stopping) break;
      row.status = 'busy';
      emitNow();
      const onFound = (n) => {
        row.found += n;
        emit();
      };
      let res = null;
      try {
        res = await listOne(row, onFound);
      } catch (err) {
        addLog('listar ' + row.link + ': ' + err.message);
        res = { groups: [], errors: [err.message], friendly: err.code === 'login' || err.friendly ? err.message : null };
      }
      if (stopping) break;
      if (res.groups.length) {
        row.status = 'done';
        row.found = res.groups.reduce((n, g) => n + g.items.length, 0);
        groups.push(...res.groups);
      } else {
        row.status = 'error';
        row.error = res.friendly || (res.errors.length ? Y.friendlyError(res.errors[res.errors.length - 1]) : 'Nenhum vídeo encontrado nesse link');
      }
      emitNow();
    }
    return groups;
  }

  async function listOne(row, onFound) {
    for (const r of resolvers) {
      const g = await r(row.link, { onFound });
      if (g) return { groups: [g], errors: [] };
    }
    const c = Y.classifyLink(row.link) || {};
    if (c.platform === 'instagram' && c.kind === 'video') {
      // A single post: no need to ask anything, it is downloaded by its link without the account.
      const code = (/\/(?:p|reel|reels|tv)\/([\w-]+)/.exec(row.link) || [])[1] || row.link;
      onFound(1);
      return { groups: [{ link: row.link, title: 'Instagram', platform: 'instagram', single: true, items: [{ id: code, platform: 'instagram', title: `${c.label.replace('Instagram · ', '')} ${code}`, url: row.link, duration: null, thumb: null, status: 'pending', note: '' }] }], errors: [] };
    }
    if (c.kind === 'ig-profile') {
      const e = new Error('Perfil inteiro do Instagram ainda não é suportado. Use as coleções salvas ou links de posts.');
      e.friendly = true;
      throw e;
    }
    if (c.kind === 'ig-collection') {
      const e = new Error('Conecte o Instagram (botão no topo) para ler as suas coleções salvas.');
      e.friendly = true;
      throw e;
    }
    const base = { jsRuntime: toolsInfo.jsRuntime, onSpawn, onLog: addLog, onFound };
    let res = await Y.listLink(toolsInfo.ytdlp, row.link, base);
    // A private playlist (or Watch later / Liked) is listed with the YouTube account, if connected.
    if (!res.groups.length && c.platform === 'youtube' && !stopping) {
      const cookies = await cookiesFor(row.link);
      if (cookies) {
        addLog('Lendo a lista com a conta do YouTube (os vídeos são baixados sem a conta)');
        try {
          res = await Y.listLink(toolsInfo.ytdlp, row.link, { ...base, cookiesFile: cookies });
        } finally {
          fs.rmSync(cookies, { force: true });
        }
      }
    }
    return res;
  }

  /** Where each group goes, and which of its videos are already there. */
  function placeGroups(groups) {
    const used = new Map();
    for (const g of groups) {
      let folder = opts.folder;
      if (opts.subfolders && !g.single) {
        let name = Y.safeName(g.title);
        const n = (used.get(name.toLowerCase()) || 0) + 1;
        used.set(name.toLowerCase(), n);
        if (n > 1) name = `${name} (${n})`;
        folder = path.join(opts.folder, name);
      }
      g.folder = folder;
      g.items.forEach((it) => (it.group = g.title));
    }
    markExisting(groups);
  }

  // The audio alone (MP3) is remembered apart from the video, so one does not skip the other.
  const hkey = (it) => historyKey(it) + (opts && opts.format === 'mp3' ? '#mp3' : '');

  function markExisting(groups) {
    if (!opts.skipExisting) return;
    for (const g of groups) {
      if (history) for (const it of g.items) if (it.status === 'pending' && history.has(hkey(it))) {
        it.status = 'exists';
        it.note = 'Já baixado antes';
      }
      const have = Y.existingIds(g.folder, opts.format === 'mp3');
      for (const it of g.items) if (it.status === 'pending' && have.has(it.id)) {
        it.status = 'exists';
        it.note = 'Já estava na pasta';
      }
    }
  }

  async function downloadGroup(g, gi) {
    const todo = g.items.filter((it) => it.status === 'pending');
    if (!todo.length) return;
    fs.mkdirSync(g.folder, { recursive: true });
    const batch = path.join(os.tmpdir(), `baixador-${process.pid}-${Date.now()}.txt`);
    fs.writeFileSync(batch, todo.map((it) => it.url).join('\n') + '\n');
    const byId = new Map(todo.map((it) => [it.id, it]));
    let cur = null; // { item, parts, part, lastFile, partBytes }

    const unfinished = (it) => it.status === 'pending' || it.status === 'busy';
    const begin = (it, parts = 1) => {
      if (cur && cur.item !== it && cur.item.status === 'busy') cur.item.status = 'pending';
      it.status = 'busy';
      it.progress = 0;
      cur = { item: it, parts, part: 0, lastFile: null, doneBytes: 0, curBytes: 0 };
      state.current = { group: gi, id: it.id, title: it.title, thumb: it.thumb, progress: 0, downloaded: 0, total: null, speed: null, eta: null, step: 'download', parts };
    };

    const onLine = (line) => {
      const ev = Y.parseLine(line);
      if (!ev || ev.type !== 'progress') addLog(line);
      if (!ev) return;
      // A post with several videos: each video has its own id, the post is its "playlist".
      const find = (e) => byId.get(e.id) || (e.list && byId.get(e.list));
      if (ev.type === 'start') {
        const it = find(ev) || todo.find(unfinished);
        if (it) begin(it, ev.parts);
      } else if (ev.type === 'progress') {
        const it = find(ev) || (cur && cur.item);
        if (!it) return;
        if (!cur || cur.item !== it) begin(it, 1);
        if (cur.lastFile && ev.filename && ev.filename !== cur.lastFile) {
          // The next stream of the same video (video first, then audio).
          cur.doneBytes += cur.curBytes;
          cur.part += 1;
          if (cur.part >= cur.parts) cur.parts = cur.part + 1;
        }
        cur.lastFile = ev.filename || cur.lastFile;
        const frac = ev.total ? Math.min(1, (ev.downloaded || 0) / ev.total) : 0;
        cur.curBytes = ev.total || ev.downloaded || 0;
        const p = Math.min(0.999, (cur.part + frac) / cur.parts);
        it.progress = p;
        Object.assign(state.current, {
          progress: p,
          downloaded: cur.doneBytes + (ev.downloaded || 0),
          total: ev.total ? cur.doneBytes + ev.total : null,
          speed: ev.speed,
          eta: ev.eta,
          step: 'download',
          part: cur.part,
          parts: cur.parts,
        });
        state.speed = ev.speed;
        emit();
      } else if (ev.type === 'postprocess') {
        if (state.current) {
          state.current.step = 'merge';
          state.current.progress = Math.max(state.current.progress, 0.999);
          emit();
        }
      } else if (ev.type === 'done') {
        const it = find(ev) || (cur && cur.item);
        if (!it) return;
        const again = it.done2;
        it.status = 'done';
        it.done2 = true;
        it.progress = 1;
        it.file = it.file || ev.file;
        let size = null;
        try {
          size = fs.statSync(ev.file).size;
        } catch {}
        it.size = again ? (it.size || 0) + (size || 0) : size;
        it.note = '';
        if (history) history.add({ key: hkey(it), title: it.title, url: it.url, file: ev.file, group: g.title });
        if (!again) runFinished++;
        if (cur && cur.item === it) cur = null;
        state.current = null;
        updateEta();
        emitNow();
      } else if (ev.type === 'error') {
        let it = ev.id && byId.get(ev.id);
        if (!it) it = cur && cur.item && cur.item.status === 'busy' ? cur.item : todo.find((x) => x.status === 'pending');
        if (!it || it.status === 'done' || it.status === 'error' || it.status === 'skipped') return;
        it.error = ev.message;
        it.note = Y.friendlyError(ev.message);
        it.status = it.note === 'Post sem vídeo' ? 'skipped' : 'error';
        if (cur && cur.item === it) cur = null;
        state.current = null;
        updateEta();
        emitNow();
      }
    };

    const args = Y.downloadArgs({
      batchFile: batch,
      folder: g.folder,
      format: opts.format,
      overwrite: !opts.skipExisting,
      ffmpegLocation: toolsInfo.ffmpegLocation,
      jsRuntime: toolsInfo.jsRuntime,
      platform: g.platform || (todo[0] && todo[0].platform) || 'youtube',
      extra: extraArgs,
    });
    addLog(`> yt-dlp (${todo.length} vídeos) → ${g.folder}`);
    try {
      await Y.runYtDlp(toolsInfo.ytdlp, args, { jsRuntime: toolsInfo.jsRuntime, onLine, onSpawn });
    } finally {
      child = null;
      fs.rmSync(batch, { force: true });
    }
    for (const it of todo) {
      if (it.status === 'busy' || it.status === 'pending') {
        if (stopping) {
          it.status = 'pending';
          it.progress = 0;
        } else {
          it.status = 'error';
          it.note = 'Não foi baixado (veja os detalhes técnicos)';
        }
      }
    }
    state.current = null;
    emitNow();
  }

  function updateEta() {
    recount();
    const elapsed = (Date.now() - runStarted) / 1000;
    state.eta = runFinished > 0 ? Math.round((elapsed / runFinished) * state.counts.pending) : null;
  }

  async function download() {
    setPhase('downloading');
    runStarted = Date.now();
    runFinished = 0;
    for (let gi = 0; gi < state.groups.length; gi++) {
      if (stopping) break;
      const g = state.groups[gi];
      await downloadGroup(g, gi);
      // Without the account Instagram sometimes asks for a pause: wait, then try those again.
      for (let attempt = 1; attempt <= 3 && !stopping; attempt++) {
        const limited = g.items.filter((it) => it.status === 'error' && /limitou/.test(it.note || ''));
        if (!limited.length) break;
        const secs = Math.round((retryWaitMs * attempt) / 1000);
        addLog(`O Instagram limitou os pedidos; tentando ${limited.length} de novo em ${secs} s (tentativa ${attempt} de 3)`);
        state.message = `O Instagram pediu uma pausa. Tentando de novo em ${secs} s…`;
        emitNow();
        await new Promise((r) => {
          const t = setTimeout(r, retryWaitMs * attempt);
          waitCancel = () => {
            clearTimeout(t);
            r();
          };
        });
        waitCancel = null;
        state.message = '';
        if (stopping) break;
        for (const it of limited) {
          it.status = 'pending';
          it.note = '';
        }
        await downloadGroup(g, gi);
      }
    }
  }

  async function guard(fn) {
    if (running) throw new Error('Já existe um download em andamento.');
    running = true;
    stopping = false;
    try {
      await fn();
      state.finishedAt = Date.now();
      setPhase(stopping ? 'stopped' : 'done');
    } catch (err) {
      addLog('ERRO: ' + (err && err.stack ? err.stack : err));
      state.finishedAt = Date.now();
      setPhase(stopping ? 'stopped' : 'error', stopping ? '' : Y.friendlyError(err.message || String(err)));
    } finally {
      running = false;
      child = null;
    }
    return state;
  }

  /** opts: { links: string, folder, format, skipExisting, subfolders } */
  function start(o) {
    const links = Y.splitLinks(Array.isArray(o.links) ? o.links.join('\n') : o.links);
    if (!links.length) throw new Error('Nenhum link do YouTube ou do Instagram reconhecido.');
    if (!o.folder) throw new Error('Escolha a pasta onde salvar.');
    opts = { format: 'best', skipExisting: true, subfolders: true, ...o };
    state = emptyState();
    state.folder = opts.folder;
    state.format = opts.format;
    state.startedAt = Date.now();
    return guard(async () => {
      await prepare();
      if (stopping) return;
      const groups = await list(links);
      if (stopping) return;
      if (!groups.length) throw new Error(state.listing.map((r) => r.error).filter(Boolean)[0] || 'Nenhum vídeo encontrado.');
      // Only for the automated checks: keep the first few videos of each list.
      if (opts.limit > 0) for (const g of groups) g.items = g.items.slice(0, opts.limit);
      placeGroups(groups);
      state.groups = groups;
      await download();
    });
  }

  /** Tries again the videos that failed (and ones left when the run was stopped). */
  function retry() {
    for (const g of state.groups) for (const it of g.items) if (it.status === 'error') {
      it.status = 'pending';
      it.note = '';
      it.error = '';
      it.progress = 0;
    }
    state.startedAt = state.startedAt || Date.now();
    return guard(async () => {
      await prepare();
      markExisting(state.groups);
      await download();
    });
  }

  function stop() {
    if (!running) return;
    stopping = true;
    addLog('Parando…');
    if (waitCancel) waitCancel();
    Y.killTree(child);
    emitNow();
  }

  function reset() {
    if (running) return state;
    state = emptyState();
    emitNow();
    return state;
  }

  /** Lists one link without downloading (used by the MCP tool listar_videos). */
  async function probe(link) {
    toolsInfo = toolsInfo || (await tools.ensure(() => {}));
    const res = await listOne({ link }, () => {});
    if (!res.groups.length) throw new Error(res.friendly || (res.errors.length ? Y.friendlyError(res.errors[res.errors.length - 1]) : 'Nenhum vídeo encontrado nesse link'));
    return res.groups;
  }

  return { start, retry, stop, reset, probe, getState: () => (recount(), state), isRunning: () => running };
}

module.exports = { createJob, emptyState };
