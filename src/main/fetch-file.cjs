'use strict';
// Downloads a URL to a file, following redirects, writing to a temp name first so a
// half-finished download never looks complete.
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');

function fetchFile(url, dest, onProgress, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 10) return reject(new Error('Too many redirects: ' + url));
    const req = https.get(url, { headers: { 'User-Agent': 'youtube-baixador' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        return resolve(fetchFile(next, dest, onProgress, redirects + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Download failed (${res.statusCode}): ${url}`));
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = dest + '.part';
      const out = fs.createWriteStream(tmp);
      const total = Number(res.headers['content-length']) || 0;
      let got = 0;
      res.on('data', (chunk) => {
        got += chunk.length;
        if (onProgress && total) onProgress(got / total);
      });
      res.pipe(out);
      out.on('finish', () => out.close(() => {
        try {
          fs.renameSync(tmp, dest);
          resolve(dest);
        } catch (err) {
          reject(err);
        }
      }));
      out.on('error', (err) => { fs.rmSync(tmp, { force: true }); reject(err); });
      res.on('error', (err) => { fs.rmSync(tmp, { force: true }); reject(err); });
    });
    req.on('error', reject);
  });
}

module.exports = { fetchFile };
