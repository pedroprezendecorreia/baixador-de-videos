'use strict';
// The two programs that do the real work, fetched on first use and kept in the app's data folder:
// yt-dlp (reads YouTube, downloads) and, on Windows, ffmpeg (joins the video and audio streams).
const fs = require('node:fs');
const path = require('node:path');
const yauzl = require('yauzl');
const { fetchFile } = require('./fetch-file.cjs');
const { RELEASE, assetName, runYtDlp } = require('./ytdlp.cjs');

const FFMPEG_ZIP = 'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl-shared.zip';
const UPDATE_EVERY_MS = 3 * 24 * 3600 * 1000;

/** Unpacks the files under bin/ of an ffmpeg build zip (ffmpeg, ffprobe and their DLLs). */
function extractBin(zipPath, destDir) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err);
      const written = [];
      zip.on('error', reject);
      zip.on('end', () => resolve(written));
      zip.on('entry', (entry) => {
        const name = entry.fileName;
        const base = path.basename(name);
        if (!/\/bin\/[^/]+$/.test(name) || /^ffplay/i.test(base)) return zip.readEntry();
        zip.openReadStream(entry, (e, stream) => {
          if (e) return reject(e);
          fs.mkdirSync(destDir, { recursive: true });
          const out = fs.createWriteStream(path.join(destDir, base));
          stream.pipe(out);
          out.on('finish', () => {
            written.push(base);
            zip.readEntry();
          });
          out.on('error', reject);
        });
      });
      zip.readEntry();
    });
  });
}

function createTools({ binDir, jsRuntime = null, log = () => {} }) {
  const ytdlp = process.env.BAIXADOR_YTDLP || path.join(binDir, assetName());
  const ffmpegDir = path.join(binDir, 'ffmpeg');
  const needsFfmpeg = process.platform === 'win32' && !process.env.BAIXADOR_FFMPEG;
  let ready = null;

  function ffmpegLocation() {
    if (process.env.BAIXADOR_FFMPEG) return process.env.BAIXADOR_FFMPEG;
    return needsFfmpeg ? ffmpegDir : null; // elsewhere the system's ffmpeg is used
  }

  function version() {
    let text = '';
    return runYtDlp(ytdlp, ['--version'], { onLine: (l, s) => { if (s === 'out') text += l; } }).then((code) => {
      if (code !== 0 || !text) throw new Error('O yt-dlp não abriu (código ' + code + ').');
      return text.trim();
    });
  }

  /**
   * Makes sure both programs are there. onStep({ step, progress, label }) reports what is
   * happening, so the window can show it the first time (a ~100 MB download).
   */
  async function ensure(onStep = () => {}) {
    if (ready) return ready;
    ready = (async () => {
      fs.mkdirSync(binDir, { recursive: true });
      if (!fs.existsSync(ytdlp)) {
        log('Baixando o yt-dlp');
        onStep({ step: 'ytdlp', progress: 0, label: 'Baixando o yt-dlp (só na primeira vez)' });
        await fetchFile(RELEASE + assetName(), ytdlp, (p) => onStep({ step: 'ytdlp', progress: p, label: 'Baixando o yt-dlp (só na primeira vez)' }));
        if (process.platform !== 'win32') fs.chmodSync(ytdlp, 0o755);
      } else if (!process.env.BAIXADOR_YTDLP && Date.now() - fs.statSync(ytdlp).mtimeMs > UPDATE_EVERY_MS) {
        // YouTube changes often and old yt-dlp versions stop working: update every few days.
        onStep({ step: 'update', progress: null, label: 'Atualizando o yt-dlp' });
        await runYtDlp(ytdlp, ['-U'], { onLine: (l) => log('yt-dlp -U: ' + l) }).catch((e) => log('update: ' + e.message));
        try {
          const now = new Date();
          fs.utimesSync(ytdlp, now, now);
        } catch {}
      }
      if (needsFfmpeg && !fs.existsSync(path.join(ffmpegDir, 'ffmpeg.exe'))) {
        log('Baixando o ffmpeg');
        const zip = path.join(binDir, 'ffmpeg.zip');
        const label = 'Baixando o ffmpeg (só na primeira vez, ~90 MB)';
        onStep({ step: 'ffmpeg', progress: 0, label });
        await fetchFile(FFMPEG_ZIP, zip, (p) => onStep({ step: 'ffmpeg', progress: p, label }));
        onStep({ step: 'ffmpeg', progress: null, label: 'Preparando o ffmpeg' });
        const tmp = ffmpegDir + '.tmp';
        fs.rmSync(tmp, { recursive: true, force: true });
        const files = await extractBin(zip, tmp);
        if (!files.includes('ffmpeg.exe')) throw new Error('O pacote do ffmpeg veio sem o ffmpeg.exe.');
        fs.rmSync(ffmpegDir, { recursive: true, force: true });
        fs.renameSync(tmp, ffmpegDir);
        fs.rmSync(zip, { force: true });
      }
      const v = await version();
      onStep({ step: 'ready', progress: 1, label: 'Ferramentas prontas' });
      return { ytdlp, version: v, ffmpegLocation: ffmpegLocation(), jsRuntime };
    })().catch((err) => {
      ready = null;
      throw err;
    });
    return ready;
  }

  return { ensure, ytdlpPath: ytdlp };
}

module.exports = { createTools, extractBin, FFMPEG_ZIP };
