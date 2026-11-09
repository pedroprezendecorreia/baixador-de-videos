'use strict';
// One download run: get the tools ready, list the videos behind every link, then download them
// group by group. Keeps a state object that the window draws; free of Electron so tests can drive it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Y = require('./ytdlp.cjs');
const D = require('./direct.cjs');
const { historyKey } = require('./history.cjs');

// Instagram posts fetched straight from its file servers, this many at a time.
const PARALLEL = 4;

const LOG_LINES = 500;
const BOT = /verificação de robô/;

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
    estimate: null, // { total, remaining, free } in bytes (guesses until each file is done)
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
function createJob({ tools, history = null, resolvers = [], cookiesFor = async () => null, onState = () => {}, log = () => {}, extraArgs = [], retryWaitMs = 60000, parallel = PARALLEL, confirmSpace = null, diskFree = null }) {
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
  let directAbort = null;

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
    state.estimate = estimate();
  }

  // ---- How much space the run takes on disk ----
  // Each file still to come is guessed from its length (or its number of pictures), using what
  // the files already downloaded in this run weigh; before the first ones, from typical sizes.
  const PER_SECOND = { instagram: 0.2e6, best: 0.6e6, 1080: 0.5e6, 720: 0.25e6, mp3: 0.03e6 };
  let freeCache = { at: 0, folder: '', free: null };
  function freeSpace(folder) {
    if (!folder) return null;
    if (diskFree) return diskFree(folder);
    if (freeCache.folder === folder && Date.now() - freeCache.at < 10000) return freeCache.free;
    let dir = folder;
    let free = null;
    for (let i = 0; i < 20 && dir; i++) {
      try {
        const st = fs.statfsSync(dir);
        free = Number(st.bavail) * Number(st.bsize);
        break;
      } catch {
        const up = path.dirname(dir);
        if (up === dir) break;
        dir = up;
      }
    }
    freeCache = { at: Date.now(), folder, free };
    return free;
  }
  function estimate() {
    const fmt = (opts && opts.format) || 'best';
    const rate = { instagram: [0, 0], youtube: [0, 0] }; // [bytes, seconds] of finished videos
    const pics = [0, 0]; // [bytes, pictures] of finished picture posts
    for (const g of state.groups)
      for (const it of g.items) {
        if (it.status !== 'done' || !it.size) continue;
        const nImg = (it.files || []).filter((f) => f.kind === 'image').length;
        const vidSecs = (it.files || []).filter((f) => f.kind === 'video').reduce((n, f) => n + (f.duration || 0), 0) || it.duration || 0;
        if (nImg && !vidSecs) {
          pics[0] += it.size;
          pics[1] += nImg;
        } else if (vidSecs > 0 && !nImg) {
          const r = rate[it.platform === 'instagram' ? 'instagram' : 'youtube'];
          r[0] += it.size;
          r[1] += vidSecs;
        }
      }
    const perSec = (platform) => {
      const r = rate[platform === 'instagram' ? 'instagram' : 'youtube'];
      if (r[1] >= 60) return r[0] / r[1];
      return platform === 'instagram' && fmt !== 'mp3' ? PER_SECOND.instagram : PER_SECOND[fmt] || PER_SECOND.best;
    };
    const perPic = pics[1] >= 3 ? pics[0] / pics[1] : 300e3;
    let done = 0;
    let remaining = 0;
    for (const g of state.groups)
      for (const it of g.items) {
        if (it.status === 'done') done += it.size || 0;
        if (it.status !== 'pending' && it.status !== 'busy') continue;
        let guess = 0;
        if (it.files && it.files.length && fmt !== 'mp3') {
          for (const f of it.files) guess += f.kind === 'image' ? perPic : (f.duration || 30) * perSec(it.platform);
        } else guess = (it.duration || (it.platform === 'instagram' ? 30 : 300)) * perSec(it.platform);
        remaining += guess;
      }
    if (!state.groups.length) return null;
    return { total: Math.round(done + remaining), remaining: Math.round(remaining), free: freeSpace(opts && opts.folder) };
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
      skipPassed(g);
    }
  }

  /**
   * Posts that versions before 1.2 skipped (pictures, private profiles) are not fetched again
   * for collections that were already downloaded: in a collection, the posts lying between
   * videos already downloaded were passed by an earlier run. Posts saved after it (above the
   * newest one downloaded) and ones it never reached (below the last one) are fetched.
   */
  function skipPassed(g) {
    if (g.platform !== 'instagram' || g.single) return;
    const hits = [];
    g.items.forEach((it, i) => it.status === 'exists' && hits.push(i));
    if (hits.length < 2) return;
    for (let i = hits[0] + 1; i < hits[hits.length - 1]; i++) {
      const it = g.items[i];
      if (it.status === 'pending' && it.oldSkip) {
        it.status = 'skipped';
        it.note = 'Já tinha passado (versão anterior)';
      }
    }
  }

  async function downloadGroup(g, gi) {
    let todo = g.items.filter((it) => it.status === 'pending');
    if (!todo.length) return;
    fs.mkdirSync(g.folder, { recursive: true });
    const mp3 = opts.format === 'mp3';
    if (mp3) {
      // Only the sound: posts with pictures only have nothing to give.
      for (const it of todo) if (it.files && it.files.length && !it.files.some((f) => f.kind === 'video')) {
        it.status = 'skipped';
        it.note = 'Post sem vídeo';
      }
      todo = todo.filter((it) => it.status === 'pending');
    } else {
      const direct = todo.filter((it) => it.files && it.files.length);
      if (direct.length) await downloadDirect(g, gi, direct);
      if (stopping) return;
      // Videos whose file address no longer works go through yt-dlp, by the post's link.
      todo = todo.filter((it) => it.status === 'pending' && (!it.files || !it.files.length || it.viaYtdlp));
    }
    if (!todo.length) return;
    let botHit = false;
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
        // YouTube asks "are you a robot?": every next video would fail the same way, and
        // insisting makes it worse. Stop here; the run waits a while and goes on (see download()).
        if (BOT.test(it.note) && !botHit) {
          botHit = true;
          it.status = 'pending';
          it.note = '';
          addLog('O YouTube pediu verificação de robô; pausando os downloads');
          Y.killTree(child);
        }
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
      if (botHit && it.status === 'error' && BOT.test(it.note || '')) {
        it.status = 'pending';
        it.note = '';
      }
      if (it.status === 'busy' || it.status === 'pending') {
        if (stopping || botHit) {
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
    return { bot: botHit };
  }

  const captionText = (it) => [it.caption, '', it.owner, it.url].filter((x, i) => x || i === 1).join('\n') + '\n';

  /** Instagram posts straight from its file servers, several at a time, without the account. */
  async function downloadDirect(g, gi, items) {
    const ctrl = new AbortController();
    directAbort = () => ctrl.abort();
    const samples = []; // [time, bytes] for the speed
    let moved = 0;
    const active = new Set();
    addLog(`> ${items.length} posts direto dos servidores do Instagram, ${parallel} por vez → ${g.folder}`);
    const tick = (it, extra) => {
      const now = Date.now();
      samples.push([now, moved]);
      while (samples.length > 2 && now - samples[0][0] > 4000) samples.shift();
      const span = (now - samples[0][0]) / 1000;
      const speed = span > 0.5 ? (moved - samples[0][1]) / span : null;
      state.speed = speed;
      state.current = { group: gi, id: it.id, title: it.title, thumb: it.thumb, progress: it.progress, downloaded: extra.downloaded, total: extra.total, speed, eta: null, step: 'download', parts: 1, page: extra.page, pages: extra.pages, active: active.size };
      emit();
    };
    try {
      await D.pool(items, parallel, async (it) => {
        if (stopping || it.status !== 'pending') return;
        it.status = 'busy';
        it.progress = 0;
        active.add(it);
        const gallery = it.kind === 'gallery' || it.files.length > 1;
        const finalDir = gallery ? path.join(g.folder, `${Y.safeName(it.title, 80)} [${it.id}]`) : null;
        const workDir = gallery ? finalDir + '.baixando' : null;
        let size = 0;
        try {
          if (gallery) {
            fs.rmSync(workDir, { recursive: true, force: true });
            fs.mkdirSync(workDir, { recursive: true });
            const pad = String(it.files.length).length < 2 ? 2 : String(it.files.length).length;
            for (let i = 0; i < it.files.length; i++) {
              if (stopping) throw Object.assign(new Error('parado'), { aborted: true });
              const f = it.files[i];
              const dest = path.join(workDir, `${String(i + 1).padStart(pad, '0')}.${D.extOf(f.url, f.kind)}`);
              size += await D.getFile(f.url, dest, {
                signal: ctrl.signal,
                onBytes: (n, got, total) => {
                  moved += n;
                  it.progress = Math.min(0.999, (i + (total ? got / total : 0)) / it.files.length);
                  tick(it, { downloaded: got, total, page: i + 1, pages: it.files.length });
                },
              });
            }
            fs.writeFileSync(path.join(workDir, 'legenda.txt'), captionText(it));
            fs.rmSync(finalDir, { recursive: true, force: true });
            await D.renameRetry(workDir, finalDir);
            it.file = finalDir;
          } else {
            const f = it.files[0];
            const dest = path.join(g.folder, `${Y.safeName(it.title, 150)} [${it.id}].${D.extOf(f.url, f.kind)}`);
            size = await D.getFile(f.url, dest, {
              signal: ctrl.signal,
              onBytes: (n, got, total) => {
                moved += n;
                it.progress = total ? Math.min(0.999, got / total) : 0;
                tick(it, { downloaded: got, total });
              },
            });
            it.file = dest;
            // The post's caption next to the video, with the same name.
            if (it.caption) fs.writeFileSync(dest.replace(/\.\w+$/, '.txt'), captionText(it));
          }
          it.status = 'done';
          it.progress = 1;
          it.size = size;
          it.note = '';
          if (history) history.add({ key: hkey(it), title: it.title, url: it.url, file: it.file, group: g.title });
          runFinished++;
          updateEta();
        } catch (err) {
          if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
          it.progress = 0;
          if (err.aborted || stopping) {
            it.status = 'pending';
          } else if (!gallery && it.files[0].kind === 'video') {
            // Try the usual way (yt-dlp, by the post's link).
            addLog(`${it.id}: ${err.message}; tentando pelo yt-dlp`);
            it.status = 'pending';
            it.viaYtdlp = true;
          } else {
            addLog(`${it.id}: ${err.message}`);
            it.status = 'error';
            it.error = err.message;
            it.note = err.status === 403 || err.status === 410 ? 'O endereço das imagens expirou; baixe a coleção de novo' : 'Falhou: ' + err.message;
          }
        } finally {
          active.delete(it);
          if (state.current && state.current.id === it.id) state.current = null;
          emitNow();
        }
      });
    } finally {
      directAbort = null;
      state.current = null;
    }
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
      let res = await downloadGroup(g, gi);
      // Instagram (without the account) asks for a pause, or YouTube asks "are you a robot?":
      // wait, longer each time, then go on from where it stopped.
      for (let attempt = 1; attempt <= 3 && !stopping; attempt++) {
        const limited = g.items.filter((it) => it.status === 'error' && /limitou/.test(it.note || ''));
        const bot = res && res.bot;
        if (!limited.length && !bot) break;
        const ms = (bot ? retryWaitMs * 5 : retryWaitMs) * attempt;
        const until = Date.now() + ms;
        addLog(bot ? `Esperando ${Math.round(ms / 60000)} min antes de continuar (tentativa ${attempt} de 3)` : `O Instagram limitou os pedidos; tentando ${limited.length} de novo em ${Math.round(ms / 1000)} s (tentativa ${attempt} de 3)`);
        const label = bot ? 'O YouTube pediu verificação de robô. Continuando sozinho em' : 'O Instagram pediu uma pausa. Tentando de novo em';
        const show = () => {
          const left = Math.max(0, Math.round((until - Date.now()) / 1000));
          state.message = `${label} ${left >= 60 ? Math.ceil(left / 60) + ' min' : left + ' s'}…`;
          state.waitUntil = until;
          emitNow();
        };
        show();
        await new Promise((r) => {
          const iv = setInterval(show, 5000);
          const t = setTimeout(done, ms);
          function done() {
            clearInterval(iv);
            clearTimeout(t);
            r();
          }
          waitCancel = done;
        });
        waitCancel = null;
        state.message = '';
        state.waitUntil = null;
        if (stopping) break;
        for (const it of limited) {
          it.status = 'pending';
          it.note = '';
        }
        res = await downloadGroup(g, gi);
        if (attempt === 3 && res && res.bot) {
          // Still blocked: leave the rest for later instead of insisting.
          endMessage = 'O YouTube continua pedindo verificação de robô. Espere algumas horas e clique em "Continuar de onde parou".';
          stopping = true;
        }
      }
    }
  }

  let endMessage = '';
  async function guard(fn) {
    if (running) throw new Error('Já existe um download em andamento.');
    running = true;
    stopping = false;
    endMessage = '';
    try {
      await fn();
      state.finishedAt = Date.now();
      setPhase(stopping ? 'stopped' : 'done', endMessage);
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
      // Not enough room on the disk for what is coming: ask before starting.
      recount();
      const est = state.estimate;
      if (confirmSpace && est && est.free != null && est.remaining > est.free) {
        addLog(`Espaço: ~${Math.round(est.remaining / 1e6)} MB a baixar, ${Math.round(est.free / 1e6)} MB livres`);
        state.message = 'Pode faltar espaço no disco. Esperando a sua confirmação…';
        emitNow();
        const go = await confirmSpace(est);
        state.message = '';
        if (!go) {
          addLog('Cancelado por falta de espaço no disco');
          stopping = true;
          return;
        }
      }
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
    if (directAbort) directAbort();
    Y.killTree(child);
    emitNow();
  }

  /**
   * "Começar do zero": the files of this run's lists (downloaded now or before) go to the
   * Recycle Bin through `trash(path)`, and the history forgets them, so the same links can be
   * downloaded again from the start. Resolves with how many files and entries were dropped.
   */
  async function forget(trash) {
    if (running) throw new Error('Pare o download antes.');
    const keys = [];
    const paths = new Set();
    for (const g of state.groups) {
      const ids = new Set(g.items.map((it) => String(it.id)));
      for (const it of g.items) {
        const k = hkey(it);
        keys.push(k);
        const e = history && history.get(k);
        if (e && e.file) paths.add(e.file);
        if (it.file) paths.add(it.file);
      }
      // Also what is in the list's folder under these posts' ids ("Título [id].mp4", "Título [id]").
      let names = [];
      try {
        names = fs.readdirSync(g.folder);
      } catch {}
      for (const n of names) {
        const m = /\[([\w-]+)\](?:\.\w+)?$/.exec(n);
        if (m && ids.has(m[1])) paths.add(path.join(g.folder, n));
      }
    }
    let files = 0;
    for (const p of paths) {
      if (!fs.existsSync(p)) continue;
      try {
        await trash(p);
        files++;
      } catch (err) {
        addLog(`lixeira ${p}: ${err.message}`);
      }
    }
    const entries = history ? history.removeMany(keys) : 0;
    addLog(`Começar do zero: ${files} arquivos para a Lixeira, ${entries} itens esquecidos no histórico`);
    return { files, entries };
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

  return { start, retry, stop, reset, forget, probe, lastOptions: () => opts, getState: () => (recount(), state), isRunning: () => running };
}

module.exports = { createJob, emptyState };
