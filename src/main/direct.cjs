'use strict';
// Downloads a file straight from a site's file server (Instagram's CDN), without any account:
// the listing already gave the address of every video and photo, so there is nothing to ask
// the site itself. Much faster than yt-dlp for Instagram posts, and several can go at once.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

/**
 * Saves `url` to `dest` (through `dest.part`, so a half-finished file never looks complete).
 * Resolves with the size. A failure has `.status` when the server answered with an error.
 */
function getFile(url, dest, { signal = null, onBytes = () => {}, timeoutMs = 60000, redirects = 0 } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(Object.assign(new Error('parado'), { aborted: true }));
    if (redirects > 5) return reject(new Error('redirecionamentos demais'));
    const lib = url.startsWith('http:') ? http : https;
    const req = lib.get(url, { headers: { 'User-Agent': UA, Accept: '*/*' }, signal: signal || undefined }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(getFile(new URL(res.headers.location, url).href, dest, { signal, onBytes, timeoutMs, redirects: redirects + 1 }));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(Object.assign(new Error(`o servidor respondeu ${res.statusCode}`), { status: res.statusCode }));
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = dest + '.part';
      const out = fs.createWriteStream(tmp);
      const total = Number(res.headers['content-length']) || null;
      let got = 0;
      let failed = false;
      const fail = (err) => {
        failed = true;
        out.destroy();
        fs.rmSync(tmp, { force: true });
        reject(signal && signal.aborted ? Object.assign(new Error('parado'), { aborted: true }) : err);
      };
      res.on('data', (chunk) => {
        got += chunk.length;
        onBytes(chunk.length, got, total);
      });
      res.on('error', fail);
      out.on('error', fail);
      res.on('aborted', () => fail(new Error('a conexão caiu')));
      // 'close', not 'finish': on Windows the file is still open at 'finish', and its folder
      // (a post's .baixando folder) cannot be renamed until it is closed.
      out.on('close', async () => {
        if (failed) return;
        if (total && got < total) return fail(new Error('o arquivo veio incompleto'));
        try {
          await renameRetry(tmp, dest);
          resolve(got);
        } catch (err) {
          reject(err);
        }
      });
      res.pipe(out);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('o servidor parou de responder')));
    req.on('error', (err) => reject(signal && signal.aborted ? Object.assign(new Error('parado'), { aborted: true }) : err));
  });
}

/**
 * fs.rename that tries again for a moment when Windows says the file or folder is busy
 * (an antivirus or the search indexer often opens a file that was just written).
 */
async function renameRetry(from, to, tries = 10) {
  for (let i = 0; ; i++) {
    try {
      return fs.renameSync(from, to);
    } catch (err) {
      if (i >= tries - 1 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
      await new Promise((r) => setTimeout(r, 100 * (i + 1)));
    }
  }
}

/** The file extension of a CDN address (…/photo.webp?…), or the usual one for its kind. */
function extOf(url, kind) {
  let p = '';
  try {
    p = new URL(url).pathname;
  } catch {}
  const m = /\.(jpe?g|png|webp|heic|avif|mp4|mov|m4v)$/i.exec(p);
  if (m) return m[1].toLowerCase().replace('jpeg', 'jpg');
  return kind === 'video' ? 'mp4' : 'jpg';
}

/** Runs `fn` over `list`, `n` at a time. */
async function pool(list, n, fn) {
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      await fn(list[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, worker));
}

module.exports = { getFile, extOf, pool, renameRetry, UA };
