'use strict';
// Everything that talks to yt-dlp: which arguments to pass, and how to read what it prints.
// Kept free of Electron so the tests can run it with plain Node.
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');

const RELEASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';

function assetName(platform = process.platform, arch = process.arch) {
  if (platform === 'win32') return arch === 'ia32' ? 'yt-dlp_x86.exe' : 'yt-dlp.exe';
  if (platform === 'darwin') return 'yt-dlp_macos';
  return arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux';
}

// ---------------------------------------------------------------------------------------------
// Links

const TAB_NAMES = { videos: 'Vídeos', shorts: 'Shorts', streams: 'Lives', live: 'Lives', playlists: 'Playlists', podcasts: 'Podcasts', releases: 'Lançamentos', featured: 'Canal inteiro' };

/** What a pasted line is, and a short label for the chip under the text box. Null if it isn't a link. */
function classifyLink(text) {
  const c = classifyRaw(text);
  if (c && !c.platform) c.platform = 'youtube';
  return c;
}

function classifyRaw(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  let u;
  try {
    u = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw);
  } catch {
    return null;
  }
  if (!/\./.test(u.hostname)) return null;
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  const isYouTube = host === 'youtube.com' || host === 'youtu.be' || host === 'youtube-nocookie.com';
  const url = u.toString();
  if (/(^|\.)instagram\.com$/.test(u.hostname)) return classifyInstagram(u);
  if (!isYouTube) return { url, kind: 'other', platform: 'web', label: 'Link (' + u.hostname + ')' };
  if (host === 'youtu.be') return { url, kind: 'video', label: 'Vídeo' };
  const parts = u.pathname.split('/').filter(Boolean);
  const list = u.searchParams.get('list');
  if (u.searchParams.get('v') || parts[0] === 'shorts' || parts[0] === 'live' || parts[0] === 'embed') {
    return { url, kind: 'video', label: 'Vídeo' };
  }
  if (parts[0] === 'playlist' && list) return { url, kind: 'playlist', label: 'Playlist' };
  let owner = null;
  let rest = parts;
  if (parts[0] && parts[0].startsWith('@')) {
    owner = decodeURIComponent(parts[0]);
    rest = parts.slice(1);
  } else if (['channel', 'c', 'user'].includes(parts[0]) && parts[1]) {
    owner = parts[0] === 'channel' ? 'Canal' : parts[1];
    rest = parts.slice(2);
  }
  if (owner) {
    const tab = (rest[0] || '').toLowerCase();
    if (!tab) return { url, kind: 'channel', label: `${owner} · Canal inteiro` };
    return { url, kind: 'tab', label: `${owner} · ${TAB_NAMES[tab] || rest[0]}` };
  }
  return { url, kind: 'other', label: 'Link do YouTube' };
}

function classifyInstagram(u) {
  const url = u.toString();
  const p = u.pathname.split('/').filter(Boolean);
  const base = { url, platform: 'instagram' };
  const saved = p.indexOf('saved');
  if (saved >= 1) {
    if (p[saved + 1] === 'all-posts' || p.length === saved + 1) return { ...base, kind: 'ig-collection', label: 'Instagram · Todos os salvos' };
    if (p[saved + 2]) return { ...base, kind: 'ig-collection', label: 'Instagram · Coleção ' + decodeURIComponent(p[saved + 1]) };
  }
  const i = p.findIndex((x) => ['p', 'reel', 'reels', 'tv'].includes(x));
  if (i >= 0 && p[i + 1]) return { ...base, kind: 'video', label: p[i] === 'p' ? 'Instagram · Post' : 'Instagram · Reel' };
  if (p[0] && !['explore', 'accounts', 'stories', 'direct'].includes(p[0])) return { ...base, kind: 'ig-profile', label: 'Instagram · Perfil @' + p[0] };
  return { ...base, kind: 'other', label: 'Link do Instagram' };
}

/** The pasted text, one link per line (commas and spaces also separate), without repeats. */
function splitLinks(text) {
  const seen = new Set();
  const out = [];
  for (const piece of String(text || '').split(/[\s,;]+/)) {
    const c = classifyLink(piece);
    if (c && !seen.has(c.url)) {
      seen.add(c.url);
      out.push(c);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Listing the videos behind a link

function listArgs(link) {
  const c = classifyLink(link) || { url: link, kind: 'other' };
  // A watch link that also names a playlist means "this video", like on the site.
  const single = c.kind === 'video';
  return ['--flat-playlist', '--dump-json', '--no-warnings', '--ignore-errors', ...(single ? ['--no-playlist'] : []), c.url];
}

/** A flat entry that is itself a list (a channel's tab), to be opened in turn. */
function isNestedList(entry) {
  if (!entry) return false;
  if (entry._type === 'playlist') return true;
  if (entry.ie_key === 'YoutubeTab') return true;
  const url = entry.url || '';
  return /youtube\.com\/(@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)\/(videos|shorts|streams|live)\b/.test(url) || /youtube\.com\/playlist\?/.test(url);
}

function videoUrl(entry) {
  const ie = String(entry.ie_key || entry.extractor_key || '');
  if (/^Youtube/i.test(ie) && /^[\w-]{11}$/.test(String(entry.id))) return `https://www.youtube.com/watch?v=${entry.id}`;
  const http = (u) => typeof u === 'string' && /^https?:/.test(u);
  if (entry._type === 'url' && http(entry.url)) return entry.url;
  // Several videos embedded in one page share the page's address; their own file link tells them apart.
  if (http(entry.webpage_url) && entry.webpage_url !== entry.playlist_webpage_url) return entry.webpage_url;
  if (http(entry.url)) return entry.url;
  if (/^[\w-]{11}$/.test(String(entry.id))) return `https://www.youtube.com/watch?v=${entry.id}`;
  return entry.webpage_url || entry.url || String(entry.id);
}

function platformOf(entry) {
  const ie = String(entry.ie_key || entry.extractor_key || entry.extractor || '');
  const url = String(entry.url || entry.webpage_url || '');
  if (/^instagram/i.test(ie) || /instagram\.com/.test(url)) return 'instagram';
  if (/^youtube/i.test(ie) || /youtube\.com|youtu\.be/.test(url)) return 'youtube';
  return 'web';
}

function toItem(entry) {
  const live = entry.live_status === 'is_live' || entry.live_status === 'is_upcoming';
  return {
    id: String(entry.id),
    platform: platformOf(entry),
    title: entry.title || String(entry.id),
    url: videoUrl(entry),
    duration: typeof entry.duration === 'number' ? entry.duration : null,
    thumb: /^[\w-]{11}$/.test(String(entry.id)) ? `https://i.ytimg.com/vi/${entry.id}/mqdefault.jpg` : null,
    status: live ? 'skipped' : 'pending',
    note: entry.live_status === 'is_upcoming' ? 'Ainda não estreou' : entry.live_status === 'is_live' ? 'Ao vivo agora, pulado' : '',
  };
}

/** Folder name for a list: the playlist or tab title, made safe for Windows. */
function safeName(text, max = 100) {
  let s = String(text || '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s = '_' + s;
  if (s.length > max) s = s.slice(0, max).trim();
  return s || 'Vídeos';
}

function groupTitle(first, link) {
  const t = first && (first.playlist_title || first.playlist);
  if (t) return String(t);
  const c = classifyLink(link);
  return c ? c.label.replace(' · ', ' - ') : 'Vídeos';
}

// ---------------------------------------------------------------------------------------------
// Downloading

const FORMATS = {
  best: { label: 'Vídeo MP4, melhor qualidade', args: ['-f', 'bv*+ba/b', '-S', 'res,fps,vcodec:h264,acodec:m4a', '--merge-output-format', 'mp4'] },
  '1080': { label: 'Vídeo MP4, até 1080p', args: ['-f', 'bv*+ba/b', '-S', 'res:1080,fps,vcodec:h264,acodec:m4a', '--merge-output-format', 'mp4'] },
  '720': { label: 'Vídeo MP4, até 720p', args: ['-f', 'bv*+ba/b', '-S', 'res:720,fps,vcodec:h264,acodec:m4a', '--merge-output-format', 'mp4'] },
  mp3: { label: 'Só o áudio (MP3)', args: ['-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '0'] },
};

// Raw numbers: the ready-made percent strings carry colour codes when yt-dlp thinks it may colour output.
const PROGRESS = 'download:BXPROG %(info.id)s %(info.playlist_id|NA)s %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s %(progress.speed)s %(progress.eta)s %(progress.filename)j';
const START = 'before_dl:BXSTART %(id)s %(playlist_id|NA)s %(format_id)s';
const DONE = 'after_move:BXDONE %(id)s %(playlist_id|NA)s %(filepath)j';

function downloadArgs({ batchFile, folder, format = 'best', overwrite = false, ffmpegLocation = null, jsRuntime = null, platform = 'youtube', extra = [] }) {
  const f = FORMATS[format] || FORMATS.best;
  return [
    ...(jsRuntime ? ['--js-runtimes', `node:${jsRuntime}`] : []),
    ...(ffmpegLocation ? ['--ffmpeg-location', ffmpegLocation] : []),
    '--batch-file', batchFile,
    '--ignore-errors',
    '--no-simulate',
    '--newline',
    '--progress',
    '--no-mtime',
    // An Instagram post with several videos is a little playlist of its own.
    ...(platform === 'instagram' ? ['--sleep-interval', '3', '--max-sleep-interval', '8'] : ['--no-playlist']),
    // A short, varying pause between YouTube videos: in a row, without pauses, YouTube soon asks
    // "are you a robot?" after a hundred or so.
    ...(platform === 'youtube' ? ['--sleep-requests', '0.75', '--sleep-interval', '2', '--max-sleep-interval', '6'] : []),
    '--retries', '10',
    '--fragment-retries', '10',
    '--extractor-retries', '3',
    ...(overwrite ? ['--force-overwrites'] : []),
    ...f.args,
    '-o', path.join(folder, '%(title).150B [%(id)s].%(ext)s'),
    '--progress-template', PROGRESS,
    '--print', START,
    '--print', DONE,
    ...extra,
  ];
}

function num(s) {
  if (s == null || s === 'NA' || s === 'None') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** One line of yt-dlp output turned into an event, or null for anything else. */
function parseLine(line) {
  let m = /BXPROG (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) (.*)$/.exec(line);
  if (m) {
    let filename = null;
    try {
      filename = JSON.parse(m[8]);
    } catch {
      filename = m[8];
    }
    return { type: 'progress', id: m[1], list: m[2] === 'NA' ? null : m[2], downloaded: num(m[3]), total: num(m[4]) || num(m[5]), speed: num(m[6]), eta: num(m[7]), filename };
  }
  m = /BXSTART (\S+) (\S+) (\S+)/.exec(line);
  if (m) return { type: 'start', id: m[1], list: m[2] === 'NA' ? null : m[2], parts: m[3] === 'NA' ? 1 : m[3].split('+').length };
  m = /BXDONE (\S+) (\S+) (.*)$/.exec(line);
  if (m) {
    let file = null;
    try {
      file = JSON.parse(m[3]);
    } catch {
      file = m[3];
    }
    return { type: 'done', id: m[1], list: m[2] === 'NA' ? null : m[2], file };
  }
  m = /^ERROR: (?:\[[^\]]+\] )?(?:([\w-]+): )?(.*)$/.exec(line.trim());
  if (m) return { type: 'error', id: m[1] || null, message: m[2] };
  if (/\[Merger\]|\[ExtractAudio\]|\[VideoConvertor\]|\[FixupM3u8\]/.test(line)) return { type: 'postprocess' };
  return null;
}

/** yt-dlp's error, said in plain Portuguese when it is a common one. */
function friendlyError(message) {
  const m = String(message || '');
  const rules = [
    [/no video in this post|There is no video/i, 'Post sem vídeo'],
    [/rate.?limit|login required|Please wait a few minutes/i, 'O Instagram limitou os pedidos sem conta. Tente de novo mais tarde.'],
    [/Requested content is not available|Restricted Video|private account/i, 'Post indisponível ou de perfil privado'],
    [/not a bot|confirm you.re not a bot/i, 'O YouTube pediu verificação de robô. Espere uns minutos e tente de novo.'],
    [/private video/i, 'O vídeo é privado'],
    [/members.only|join this channel|available to this channel.s members/i, 'Só para membros do canal'],
    [/confirm your age|age.restricted|inappropriate for some users/i, 'Exige login (restrição de idade)'],
    [/not available in your country|blocked it in your country|geo.?restrict/i, 'Bloqueado no seu país'],
    [/premieres? in|will begin in|upcoming/i, 'Ainda não estreou'],
    [/copyright/i, 'Removido por direitos autorais'],
    [/has been removed|account associated with this video has been terminated/i, 'O vídeo foi removido'],
    [/video unavailable|this video is (?:no longer )?unavailable/i, 'Vídeo indisponível'],
    [/HTTP Error 403|Forbidden/i, 'O YouTube recusou o download (erro 403). Tente de novo.'],
    [/HTTP Error 429|Too Many Requests/i, 'Muitos pedidos seguidos. Espere uns minutos e tente de novo.'],
    [/No space left|Errno 28/i, 'Sem espaço no disco'],
    [/Permission denied|Errno 13/i, 'Sem permissão para gravar na pasta'],
    [/ffmpeg|ffprobe/i, 'Falha ao juntar vídeo e áudio (ffmpeg)'],
    [/HTTP Error 404|Not Found/i, 'Link não encontrado (erro 404)'],
    [/Unable to download webpage|getaddrinfo|timed out|Connection|Network/i, 'Sem conexão com o YouTube'],
  ];
  for (const [re, text] of rules) if (re.test(m)) return text;
  return m.length > 160 ? m.slice(0, 157) + '…' : m || 'Falhou';
}

// ---------------------------------------------------------------------------------------------
// Running it

function lineReader(onLine) {
  let pending = '';
  // A letter like "ã" takes two bytes and may be split between two chunks.
  const decoder = new StringDecoder('utf8');
  return {
    push(chunk) {
      pending += decoder.write(chunk);
      const lines = pending.split(/\r?\n|\r/);
      pending = lines.pop();
      lines.forEach((l) => l && onLine(l));
    },
    end() {
      pending += decoder.end();
      if (pending) onLine(pending);
      pending = '';
    },
  };
}

function killTree(child) {
  if (!child || child.exitCode != null) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
  } else {
    try {
      child.kill('SIGTERM');
    } catch {}
  }
}

/**
 * Runs yt-dlp. Every output line (stdout and stderr) goes to onLine. Resolves with the exit
 * code; never rejects for a non-zero exit (errors per video are normal with --ignore-errors).
 */
function runYtDlp(exe, args, { jsRuntime = null, onLine = () => {}, onSpawn = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' };
    if (jsRuntime) env.ELECTRON_RUN_AS_NODE = '1';
    const child = spawn(exe, args, { env, windowsHide: true });
    onSpawn(child);
    const out = lineReader((l) => onLine(l, 'out'));
    const err = lineReader((l) => onLine(l, 'err'));
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    child.on('error', reject);
    child.on('close', (code) => {
      out.end();
      err.end();
      resolve(code);
    });
  });
}

/**
 * Lists the videos behind one pasted link as groups (a channel link becomes one group per tab).
 * onFound(count) is called as videos are found.
 */
async function listLink(exe, link, { jsRuntime = null, cookiesFile = null, onFound = () => {}, onLog = () => {}, onSpawn = () => {}, depth = 0 } = {}) {
  const entries = [];
  const nested = [];
  const errors = [];
  const args = [...(jsRuntime ? ['--js-runtimes', `node:${jsRuntime}`] : []), ...(cookiesFile ? ['--cookies', cookiesFile] : []), ...listArgs(link)];
  await runYtDlp(exe, args, {
    jsRuntime,
    onSpawn,
    onLine(line, stream) {
      if (stream === 'out' && line.startsWith('{')) {
        try {
          const e = JSON.parse(line);
          if (depth < 2 && isNestedList(e)) nested.push(e);
          else if (e.id) {
            entries.push(e);
            onFound(1);
          }
          return;
        } catch {}
      }
      onLog(line);
      const ev = parseLine(line);
      if (ev && ev.type === 'error') errors.push(ev.message);
    },
  });
  const groups = [];
  if (entries.length) {
    const seen = new Set();
    const items = [];
    for (const e of entries) {
      if (seen.has(String(e.id))) continue;
      seen.add(String(e.id));
      items.push(toItem(e));
    }
    const kind = (classifyLink(link) || {}).kind;
    groups.push({ link, title: groupTitle(entries[0], link), platform: items[0].platform, single: kind === 'video' || (entries.length === 1 && !entries[0].playlist_title), items });
  }
  for (const n of nested) {
    const sub = await listLink(exe, n.url || n.webpage_url, { jsRuntime, cookiesFile, onFound, onLog, onSpawn, depth: depth + 1 });
    groups.push(...sub.groups);
    errors.push(...sub.errors);
  }
  return { groups, errors };
}

/** Files already in the folder for a video id (named "... [id].ext" by this program). */
/** audio: true → only audio files count (MP3 mode); false → only videos; undefined → any. */
function existingIds(folder, audio) {
  const ids = new Set();
  let names = [];
  try {
    names = fs.readdirSync(folder);
  } catch {
    return ids;
  }
  for (const n of names) {
    if (/\.(part|ytdl|temp|tmp|txt)$/i.test(n) || /\.part-Frag/i.test(n) || /\.f\d+\.\w+$/.test(n)) continue;
    const m = /\[([\w-]+)\]\.(\w+)$/.exec(n);
    if (!m) {
      // A post with several pages is a folder of its own: "Título [código]".
      const d = /\[([\w-]+)\]$/.exec(n);
      if (d && audio !== true) ids.add(d[1]);
      continue;
    }
    const isAudio = /^(mp3|m4a|opus|ogg|wav|aac|flac)$/i.test(m[2]);
    if (audio === undefined || audio === isAudio) ids.add(m[1]);
  }
  return ids;
}

module.exports = {
  RELEASE,
  assetName,
  classifyLink,
  splitLinks,
  listArgs,
  isNestedList,
  toItem,
  safeName,
  groupTitle,
  FORMATS,
  downloadArgs,
  parseLine,
  friendlyError,
  runYtDlp,
  listLink,
  existingIds,
  killTree,
};
