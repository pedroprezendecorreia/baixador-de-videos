'use strict';
// Runs the real yt-dlp against videos served from this machine (YouTube itself is not needed).
// Needs: BAIXADOR_TEST_YTDLP=<path to yt-dlp> and BAIXADOR_TEST_SITE=<http base serving
// clip1.mp4, clip2.mp4, clip3.mp4 and lista.html with the three as <video> tags>; ffmpeg on PATH.
const test = require('node:test');
require('../src/main/i18n.cjs').setLang('pt'); // these checks compare the Portuguese texts
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createJob } = require('../src/main/job.cjs');

const YTDLP = process.env.BAIXADOR_TEST_YTDLP;
const SITE = process.env.BAIXADOR_TEST_SITE;
const skip = !YTDLP || !SITE ? 'set BAIXADOR_TEST_YTDLP and BAIXADOR_TEST_SITE' : false;

function tools() {
  return { ensure: async (onStep) => (onStep({ step: 'ready', progress: 1, label: 'ok' }), { ytdlp: YTDLP, version: 'test', ffmpegLocation: null, jsRuntime: null }) };
}

test('lists a page of videos, a single video and a broken link, downloads them, then skips them next time', { skip, timeout: 180000 }, async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-e2e-'));
  const phases = [];
  let sawProgress = false;
  const job = createJob({
    tools: tools(),
    onState: (s) => {
      if (phases[phases.length - 1] !== s.phase) phases.push(s.phase);
      if (s.current && s.current.progress > 0) sawProgress = true;
    },
    extraArgs: ['--limit-rate', '400K'],
  });
  const links = `${SITE}/lista.html\n${SITE}/clip1.mp4\n${SITE}/nao-existe.mp4`;
  let s = await job.start({ links, folder, format: 'best', skipExisting: true, subfolders: true });
  assert.deepStrictEqual(phases, ['preparing', 'listing', 'downloading', 'done']);
  assert.ok(sawProgress, 'progress was reported while downloading');
  assert.strictEqual(s.listing.length, 3);
  assert.strictEqual(s.listing[2].status, 'error');
  const page = s.groups.find((g) => g.title === 'Minha lista de teste');
  assert.ok(page, 'page group: ' + s.groups.map((g) => g.title));
  assert.strictEqual(page.items.length, 3);
  assert.deepStrictEqual(page.items.map((i) => i.status), ['done', 'done', 'done']);
  assert.strictEqual(page.folder, path.join(folder, 'Minha lista de teste'));
  for (const it of page.items) assert.ok(fs.existsSync(it.file) && it.size > 1e5, it.file);
  const single = s.groups.find((g) => g.single);
  assert.strictEqual(single.folder, folder);
  assert.strictEqual(single.items[0].status, 'done');
  assert.ok(fs.existsSync(path.join(folder, 'clip1 [clip1].mp4')));
  assert.strictEqual(s.counts.done, 4);

  // Second run: nothing is downloaded again. (On YouTube the listed id is the file's id, so all
  // four are recognised up front; videos embedded in a page get their file's name as id, so
  // here yt-dlp itself sees the files are there.)
  const before = fs.readdirSync(folder, { recursive: true }).sort();
  job.reset();
  s = await job.start({ links, folder, format: 'best', skipExisting: true, subfolders: true });
  assert.ok(s.counts.exists >= 1);
  assert.strictEqual(s.counts.exists + s.counts.done, 4);
  assert.deepStrictEqual(fs.readdirSync(folder, { recursive: true }).sort(), before);
});

test('MP3 mode leaves only the audio', { skip, timeout: 120000 }, async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-mp3-'));
  const job = createJob({ tools: tools() });
  const s = await job.start({ links: `${SITE}/clip2.mp4`, folder, format: 'mp3', skipExisting: true, subfolders: true });
  assert.strictEqual(s.counts.done, 1, JSON.stringify(s.log.slice(-10)));
  assert.match(s.groups[0].items[0].file, /\[clip2\]\.mp3$/);
  assert.deepStrictEqual(fs.readdirSync(folder), ['clip2 [clip2].mp3']);
});

test('stopping in the middle leaves the rest for later, and continuing finishes them', { skip, timeout: 180000 }, async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-stop-'));
  let stopped = false;
  const job = createJob({
    tools: tools(),
    extraArgs: ['--limit-rate', '150K'],
    onState: (s) => {
      if (!stopped && s.phase === 'downloading' && s.counts.done >= 1 && s.current && s.current.progress > 0.1) {
        stopped = true;
        job.stop();
      }
    },
  });
  let s = await job.start({ links: `${SITE}/lista.html`, folder, format: 'best', skipExisting: true, subfolders: false });
  assert.strictEqual(s.phase, 'stopped');
  assert.ok(s.counts.done >= 1 && s.counts.pending >= 1, JSON.stringify(s.counts));
  s = await job.retry();
  assert.strictEqual(s.phase, 'done');
  assert.strictEqual(s.counts.done + s.counts.exists, 3, JSON.stringify(s.counts));
});

test('the history skips videos downloaded before even after the files were moved away', { skip, timeout: 120000 }, async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-hist-'));
  const { createHistory } = require('../src/main/history.cjs');
  const history = createHistory(path.join(folder, '..', path.basename(folder) + '-historico.jsonl'));
  const job = createJob({ tools: tools(), history });
  const links = `${SITE}/clip3.mp4`;
  let s = await job.start({ links, folder, format: 'best', skipExisting: true, subfolders: false });
  assert.strictEqual(s.counts.done, 1, JSON.stringify(s.log.slice(-10)));
  assert.strictEqual(history.count(), 1);
  assert.strictEqual(history.list()[0].file, s.groups[0].items[0].file);
  for (const f of fs.readdirSync(folder)) fs.rmSync(path.join(folder, f));
  job.reset();
  s = await job.start({ links, folder, format: 'best', skipExisting: true, subfolders: false });
  assert.deepStrictEqual([s.counts.done, s.counts.exists], [0, 1]);
  assert.strictEqual(s.groups[0].items[0].note, 'Já baixado antes');
  assert.deepStrictEqual(fs.readdirSync(folder), []);
  // "Baixar de novo" ignores the history.
  job.reset();
  s = await job.start({ links, folder, format: 'best', skipExisting: false, subfolders: false });
  assert.strictEqual(s.counts.done, 1);
});

test('the audio (MP3) of a video downloaded before is not skipped, and vice versa', { skip, timeout: 120000 }, async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-hmp3-'));
  const { createHistory } = require('../src/main/history.cjs');
  const history = createHistory(path.join(folder, '..', path.basename(folder) + '-h.jsonl'));
  const job = createJob({ tools: tools(), history });
  const links = `${SITE}/clip2.mp4`;
  let s = await job.start({ links, folder, format: 'best', skipExisting: true, subfolders: false });
  assert.strictEqual(s.counts.done, 1);
  job.reset();
  s = await job.start({ links, folder, format: 'mp3', skipExisting: true, subfolders: false });
  assert.strictEqual(s.counts.done, 1, 'mp3 after mp4');
  job.reset();
  s = await job.start({ links, folder, format: 'mp3', skipExisting: true, subfolders: false });
  assert.strictEqual(s.counts.exists, 1, 'mp3 again is skipped');
});
