'use strict';
// Self-update from the project's GitHub releases: look at the latest release, download its
// Windows installer, check it is byte-for-byte the file GitHub published, then run it silently.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { fetchFile } = require('./fetch-file.cjs');

/** 1 when a is newer than b, -1 when older, 0 when equal ("v1.0.10" > "1.0.9"). */
function compareVersions(a, b) {
  const pa = String(a).replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function createUpdater({ repo, currentVersion, tmpDir, fetchImpl = fetch, log = () => {} }) {
  let latest = null;

  async function check() {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'baixador-de-videos' },
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const release = await res.json();
    const version = String(release.tag_name || '').replace(/^v/, '');
    // Windows gets the installer; a Mac gets the .dmg (opened from the release page, see app.js).
    const want = process.platform === 'darwin' ? /\.dmg$/i : /Setup-.*\.exe$/i;
    const asset = (release.assets || []).find((a) => want.test(a.name));
    latest = { version, asset, url: release.html_url };
    return {
      current: currentVersion,
      latest: version,
      available: !!asset && compareVersions(version, currentVersion) > 0,
      notes: release.body || '',
      url: release.html_url,
      size: asset ? asset.size : 0,
    };
  }

  /** Downloads the newer installer and proves it matches what GitHub published. */
  async function download(onProgress) {
    if (!latest || !latest.asset) await check();
    const { asset } = latest;
    if (!asset) throw new Error('The latest release has no Windows installer');
    const file = path.join(tmpDir, asset.name);
    fs.mkdirSync(tmpDir, { recursive: true });
    await fetchFile(asset.browser_download_url, file, onProgress);
    if (fs.statSync(file).size !== asset.size) throw new Error('The download is incomplete');
    if (asset.digest && asset.digest !== `sha256:${sha256(file)}`) {
      fs.rmSync(file, { force: true });
      throw new Error('The download does not match the published installer');
    }
    log(`update ${latest.version} downloaded and verified`);
    return file;
  }

  /** Runs the installer silently; it replaces this app and opens the new version. */
  function install(file) {
    spawn(file, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  }

  return { check, download, install };
}

module.exports = { createUpdater, compareVersions };
