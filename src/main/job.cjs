'use strict';
// One download run: get the tools ready, list the videos behind every link, then download them
// group by group. Keeps a state object that the window draws; free of Electron so tests can drive it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Y = require('./ytdlp.cjs');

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

function createJob({ tools, onState = () => {}, log = () => {}, extraArgs = [] }) {
  let state = emptyState();
  let child = null;
  let stopping = false;
  let running = false;
  let timer = null;
  let toolsInfo = null;
  let opts = null;
  let runStarted = 0;
  let runFinished = 0;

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
      const res = await Y.listLink(toolsInfo.ytdlp, row.link, {
        jsRuntime: toolsInfo.jsRuntime,
        onSpawn,
        onLog: addLog,
        onFound: (n) => {
          row.found += n;
          emit();
        },
      });
      if (stopping) break;
      if (res.groups.length) {
        row.status = 'done';
        row.found = res.groups.reduce((n, g) => n + g.items.length, 0);
        groups.push(...res.groups);
      } else {
        row.status = 'error';
        row.error = res.errors.length ? Y.friendlyError(res.errors[res.errors.length - 1]) : 'Nenhum vídeo encontrado nesse link';
      }
      emitNow();
    }
    return groups;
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

  function markExisting(groups) {
    if (!opts.skipExisting) return;
    for (const g of groups) {
      const have = Y.existingIds(g.folder);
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
      if (ev.type === 'start') {
        const it = byId.get(ev.id) || todo.find(unfinished);
        if (it) begin(it, ev.parts);
      } else if (ev.type === 'progress') {
        const it = byId.get(ev.id) || (cur && cur.item);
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
        const it = byId.get(ev.id) || (cur && cur.item);
        if (!it) return;
        it.status = 'done';
        it.progress = 1;
        it.file = ev.file;
        try {
          it.size = fs.statSync(ev.file).size;
        } catch {
          it.size = null;
        }
        it.note = '';
        runFinished++;
        if (cur && cur.item === it) cur = null;
        state.current = null;
        updateEta();
        emitNow();
      } else if (ev.type === 'error') {
        let it = ev.id && byId.get(ev.id);
        if (!it) it = cur && cur.item && cur.item.status === 'busy' ? cur.item : todo.find((x) => x.status === 'pending');
        if (!it || it.status === 'done' || it.status === 'error') return;
        it.status = 'error';
        it.error = ev.message;
        it.note = Y.friendlyError(ev.message);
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
      await downloadGroup(state.groups[gi], gi);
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
    const links = Y.splitLinks(o.links);
    if (!links.length) throw new Error('Cole pelo menos um link do YouTube.');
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
    Y.killTree(child);
    emitNow();
  }

  function reset() {
    if (running) return state;
    state = emptyState();
    emitNow();
    return state;
  }

  return { start, retry, stop, reset, getState: () => (recount(), state), isRunning: () => running };
}

module.exports = { createJob, emptyState };
