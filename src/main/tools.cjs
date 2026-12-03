'use strict';
const L = require('./i18n.cjs');
// The two programs that do the real work, fetched on first use and kept in the app's data folder:
// yt-dlp (reads YouTube, downloads) and, on Windows and Mac, ffmpeg (joins the video and audio streams).
const fs = require('node:fs');
const path = require('node:path');
const yauzl = require('yauzl');
const { fetchFile } = require('./fetch-file.cjs');
const { RELEASE, assetName, runYtDlp } = require('./ytdlp.cjs');

const FFMPEG_ZIP = 'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl-shared.zip';
// Mac: Martin Riedl's static builds (one zip per program). The release link sometimes answers 404
// for a moment, so the snapshot build is the fallback.
const macZips = (name, arch = process.arch === 'arm64' ? 'arm64' : 'amd64') =>
  ['release', 'snapshot'].map((k) => `https://ffmpeg.martin-riedl.de/redirect/latest/macos/${arch}/${k}/${name}.zip`);
const UPDATE_EVERY_MS = 3 * 24 * 3600 * 1000;

/** Unpacks the files under bin/ of an ffmpeg build zip (ffmpeg, ffprobe and their DLLs), or the files `keep` picks. */
function extractBin(zipPath, destDir, keep = (name, base) => /\/bin\/[^/]+$/.test(name) && !/^ffplay/i.test(base)) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err);
      const written = [];
      zip.on('error', reject);
      zip.on('end', () => resolve(written));
      zip.on('entry', (entry) => {
        const name = entry.fileName;
        const base = path.basename(name);
        if (!keep(name, base)) return zip.readEntry();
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
  const mac = process.platform === 'darwin';
  const needsFfmpeg = (process.platform === 'win32' || mac) && !process.env.BAIXADOR_FFMPEG;
  const ffmpegExe = mac ? 'ffmpeg' : 'ffmpeg.exe';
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
        onStep({ step: 'ytdlp', progress: 0, label: L.t('tools.ytdlp') });
        await fetchFile(RELEASE + assetName(), ytdlp, (p) => onStep({ step: 'ytdlp', progress: p, label: L.t('tools.ytdlp') }));
        if (process.platform !== 'win32') fs.chmodSync(ytdlp, 0o755);
      } else if (!process.env.BAIXADOR_YTDLP && Date.now() - fs.statSync(ytdlp).mtimeMs > UPDATE_EVERY_MS) {
        // YouTube changes often and old yt-dlp versions stop working: update every few days.
        onStep({ step: 'update', progress: null, label: L.t('tools.update') });
        await runYtDlp(ytdlp, ['-U'], { onLine: (l) => log('yt-dlp -U: ' + l) }).catch((e) => log('update: ' + e.message));
        try {
          const now = new Date();
          fs.utimesSync(ytdlp, now, now);
        } catch {}
      }
      if (needsFfmpeg && !fs.existsSync(path.join(ffmpegDir, ffmpegExe))) {
        log('Baixando o ffmpeg');
        const zip = path.join(binDir, 'ffmpeg.zip');
        const label = L.t('tools.ffmpeg');
        const tmp = ffmpegDir + '.tmp';
        fs.rmSync(tmp, { recursive: true, force: true });
        let files = [];
        if (mac) {
          // ffmpeg joins video and audio; ffprobe is what yt-dlp asks for MP3.
          const names = ['ffmpeg', 'ffprobe'];
          for (const [i, name] of names.entries()) {
            let last = null;
            for (const url of macZips(name)) {
              try {
                await fetchFile(url, zip, (p) => onStep({ step: 'ffmpeg', progress: (i + p) / names.length, label }));
                last = null;
                break;
              } catch (e) {
                last = e;
                log(`${name}: ${e.message}`);
              }
            }
            if (last) throw last;
            files.push(...(await extractBin(zip, tmp, (_n, base) => base === name)));
            fs.chmodSync(path.join(tmp, name), 0o755);
          }
        } else {
          onStep({ step: 'ffmpeg', progress: 0, label });
          await fetchFile(FFMPEG_ZIP, zip, (p) => onStep({ step: 'ffmpeg', progress: p, label }));
          onStep({ step: 'ffmpeg', progress: null, label: L.t('tools.ffmpegPrep') });
          files = await extractBin(zip, tmp);
        }
        if (!files.includes(ffmpegExe)) throw new Error(`The ffmpeg package came without ${ffmpegExe}.`);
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
