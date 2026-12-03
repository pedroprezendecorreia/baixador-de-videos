'use strict';
// 1.2: Instagram posts fetched straight from the file servers (several at a time), carousels and
// photos in a folder of their own, posts passed by older versions left out, the disk estimate and
// "Começar do zero". The file server is a local one; no yt-dlp is needed.
const test = require('node:test');
require('../src/main/i18n.cjs').setLang('pt'); // these checks compare the Portuguese texts
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createJob } = require('../src/main/job.cjs');
const { createHistory } = require('../src/main/history.cjs');
const IG = require('../src/main/instagram.cjs');

const tools = { ensure: async () => ({ ytdlp: '/nao/existe/yt-dlp', version: 'test', ffmpegLocation: null, jsRuntime: null }) };

async function cdn() {
  let active = 0;
  let maxActive = 0;
  const hits = [];
  const srv = http.createServer((req, res) => {
    hits.push(req.url);
    if (req.url.includes('gone')) return res.writeHead(403).end('expired');
    active++;
    maxActive = Math.max(maxActive, active);
    const body = Buffer.alloc(req.url.includes('.mp4') ? 200000 : 50000, req.url.length % 256);
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': body.length });
    // Slowly, so several downloads overlap.
    setTimeout(() => {
      res.end(body);
      active--;
    }, 150);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  return { base, hits, max: () => maxActive, close: () => srv.close() };
}

const img = (base, name) => ({ image_versions2: { candidates: [{ url: `${base}/${name}-small.jpg`, width: 150, height: 150 }, { url: `${base}/${name}.jpg`, width: 1080, height: 1350 }] } });
const vid = (base, name, secs = 10) => ({ media_type: 2, video_duration: secs, video_versions: [{ url: `${base}/${name}-480.mp4`, width: 480, height: 854 }, { url: `${base}/${name}.mp4`, width: 720, height: 1280 }], ...img(base, name + '-capa') });
const user = { username: 'autor', is_private: false };

function media(base) {
  return {
    photo: { code: 'FOTO1', media_type: 1, caption: { text: 'Uma foto' }, user, ...img(base, 'foto1') },
    reel: { code: 'REEL1', media_type: 2, product_type: 'clips', video_duration: 10, caption: { text: 'Um reel' }, user, ...vid(base, 'reel1') },
    carousel: {
      code: 'CARR1',
      media_type: 8,
      caption: { text: 'Carrossel: foto, vídeo, foto' },
      user,
      ...img(base, 'carr1-capa'),
      carousel_media: [{ media_type: 1, ...img(base, 'carr1-a') }, { ...vid(base, 'carr1-b', 6) }, { media_type: 1, ...img(base, 'carr1-c') }],
    },
    videos: { code: 'CARR2', media_type: 8, caption: { text: 'Carrossel de vídeos' }, user, ...img(base, 'carr2'), carousel_media: [vid(base, 'carr2-a'), vid(base, 'carr2-b'), vid(base, 'carr2-c')] },
    priv: { code: 'PRIV1', media_type: 2, video_duration: 5, caption: { text: 'Perfil privado' }, user: { username: 'fechado', is_private: true }, ...vid(base, 'priv1') },
  };
}

function jobFor(items, { history = null, format = 'best', confirmSpace = null, diskFree = null } = {}) {
  const states = [];
  const job = createJob({
    tools,
    history,
    confirmSpace,
    diskFree,
    resolvers: [async (link) => (/saved/.test(link) ? { link, title: 'Instagram - Coleção', platform: 'instagram', single: false, items: items() } : null)],
    onState: (s) => states.push(JSON.parse(JSON.stringify({ estimate: s.estimate, current: s.current }))),
  });
  const run = (folder) => job.start({ links: 'https://www.instagram.com/pedro/saved/colecao/123/', folder, format, skipExisting: true, subfolders: true });
  return { job, run, states };
}

test('a post becomes its files: carousels and photos get a folder, a single video is one file', () => {
  const m = media('https://cdn.example');
  const car = IG.postItem(m.carousel);
  assert.strictEqual(car.kind, 'gallery');
  assert.deepStrictEqual(car.files.map((f) => [f.kind, f.url]), [['image', 'https://cdn.example/carr1-a.jpg'], ['video', 'https://cdn.example/carr1-b.mp4'], ['image', 'https://cdn.example/carr1-c.jpg']]);
  assert.strictEqual(car.status, 'pending');
  const reel = IG.postItem(m.reel);
  assert.strictEqual(reel.kind, 'video');
  assert.deepStrictEqual(reel.files.map((f) => f.url), ['https://cdn.example/reel1.mp4']);
  const photo = IG.postItem(m.photo);
  assert.deepStrictEqual([photo.kind, photo.status, photo.oldSkip], ['gallery', 'pending', true]);
  assert.strictEqual(IG.postItem(m.videos).files.length, 3);
  // A private profile's post can be fetched from the file server (no account needed for that).
  const priv = IG.postItem(m.priv);
  assert.deepStrictEqual([priv.status, priv.oldSkip], ['pending', true]);
  assert.strictEqual(IG.postItem({ code: 'X', media_type: 1, user }).status, 'skipped');
  // A video without its address in the list: the usual way (yt-dlp), never its cover as the video.
  const noAddr = IG.postItem({ code: 'Y', media_type: 2, user, ...img('https://cdn.example', 'y') });
  assert.deepStrictEqual([noAddr.kind, noAddr.files.length, noAddr.status], ['video', 0, 'pending']);
});

test('downloads every page of every post, several at a time, into a folder per post', { timeout: 60000 }, async () => {
  const s3 = await cdn();
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-v12-'));
  const hist = createHistory(path.join(folder, 'h.jsonl'));
  try {
    const m = media(s3.base);
    const { run, states } = jobFor(() => [m.photo, m.reel, m.carousel, m.videos, m.priv].map(IG.postItem), { history: hist });
    const s = await run(folder);
    assert.strictEqual(s.phase, 'done', s.log.join('\n'));
    assert.deepStrictEqual(s.groups[0].items.map((i) => i.status), ['done', 'done', 'done', 'done', 'done'], s.groups[0].items.map((i) => i.note).join(' | '));
    const dir = path.join(folder, 'Instagram - Coleção');
    const names = fs.readdirSync(dir).sort();
    assert.deepStrictEqual(names, ['Carrossel de vídeos · @autor [CARR2]', 'Carrossel_ foto, vídeo, foto · @autor [CARR1]', 'Perfil privado · @fechado [PRIV1].mp4', 'Perfil privado · @fechado [PRIV1].txt', 'Uma foto · @autor [FOTO1]', 'Um reel · @autor [REEL1].mp4', 'Um reel · @autor [REEL1].txt'].sort());
    assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'Carrossel_ foto, vídeo, foto · @autor [CARR1]')).sort(), ['01.jpg', '02.mp4', '03.jpg', 'legenda.txt']);
    assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'Carrossel de vídeos · @autor [CARR2]')).sort(), ['01.mp4', '02.mp4', '03.mp4', 'legenda.txt']);
    assert.match(fs.readFileSync(path.join(dir, 'Uma foto · @autor [FOTO1]', 'legenda.txt'), 'utf8'), /Uma foto\n\n@autor\nhttps:\/\/www\.instagram\.com\/p\/FOTO1\//);
    assert.strictEqual(fs.statSync(path.join(dir, 'Um reel · @autor [REEL1].mp4')).size, 200000);
    // Largest version only, never the small ones.
    assert.ok(!s3.hits.some((h) => /small|-480/.test(h)), s3.hits.join(' '));
    assert.ok(s3.max() >= 3, 'downloads overlapped: ' + s3.max());
    assert.strictEqual(hist.count(), 5);
    // The estimate: a guess before, the real size at the end, and the free space.
    const first = states.find((x) => x.estimate && x.estimate.remaining > 0);
    assert.ok(first && first.estimate.total > 1e6, JSON.stringify(first));
    assert.strictEqual(s.estimate.remaining, 0);
    assert.strictEqual(s.estimate.total, s.bytes);
    assert.ok(s.estimate.free > 0);
    assert.ok(states.some((x) => x.current && x.current.pages === 3 && x.current.page >= 1), 'shows the page of a carousel');

    // Next run: nothing again (history and the folders/files are recognised).
    const again = await jobFor(() => [m.photo, m.reel, m.carousel, m.videos, m.priv].map(IG.postItem), { history: createHistory(path.join(folder, 'h2.jsonl')) }).run(folder);
    assert.deepStrictEqual(again.groups[0].items.map((i) => i.status), ['exists', 'exists', 'exists', 'exists', 'exists']);
  } finally {
    s3.close();
  }
});

test('posts the older versions passed (between videos already downloaded) are left out; newer and unreached ones are fetched', { timeout: 60000 }, async () => {
  const s3 = await cdn();
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-v12-'));
  const hist = createHistory(path.join(folder, 'h.jsonl'));
  try {
    const m = media(s3.base);
    const P = (code) => ({ ...m.photo, code });
    const V = (code) => ({ ...m.reel, code });
    // Order of the saved list: newest first. VA and VB were downloaded by 1.1.
    hist.add({ key: 'instagram:VA', title: 'a' });
    hist.add({ key: 'instagram:VB', title: 'b' });
    const list = () => [P('NOVA'), V('VA'), P('PASSOU'), { ...m.priv, code: 'PRIVPASSOU' }, V('VB'), P('DEPOIS'), V('VC')].map(IG.postItem);
    const s = await jobFor(list, { history: hist }).run(folder);
    const st = Object.fromEntries(s.groups[0].items.map((i) => [i.id, i.status]));
    assert.deepStrictEqual(st, { NOVA: 'done', VA: 'exists', PASSOU: 'skipped', PRIVPASSOU: 'skipped', VB: 'exists', DEPOIS: 'done', VC: 'done' });
    assert.strictEqual(s.groups[0].items[2].note, 'Já tinha passado (versão anterior)');
  } finally {
    s3.close();
  }
});

test('an expired picture address is an error that says to list again; MP3 mode leaves pictures out', { timeout: 60000 }, async () => {
  const s3 = await cdn();
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-v12-'));
  try {
    const m = media(s3.base);
    const gone = { ...m.photo, code: 'GONE1', ...img(s3.base, 'gone') };
    const s = await jobFor(() => [gone].map(IG.postItem)).run(folder);
    assert.strictEqual(s.groups[0].items[0].status, 'error');
    assert.match(s.groups[0].items[0].note, /expirou/);
    assert.deepStrictEqual(fs.readdirSync(path.join(folder, 'Instagram - Coleção')), [], 'no half-made folder is left');
    const mp3 = await jobFor(() => [m.photo].map(IG.postItem), { format: 'mp3' }).run(fs.mkdtempSync(path.join(os.tmpdir(), 'bx-v12-')));
    assert.deepStrictEqual([mp3.groups[0].items[0].status, mp3.groups[0].items[0].note], ['skipped', 'Post sem vídeo']);
  } finally {
    s3.close();
  }
});

test('"Começar do zero" sends the list\'s files to the Recycle Bin and forgets them, so they download again', { timeout: 60000 }, async () => {
  const s3 = await cdn();
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-v12-'));
  const hist = createHistory(path.join(folder, 'h.jsonl'));
  try {
    const m = media(s3.base);
    const keep = path.join(folder, 'Instagram - Coleção', 'outro arquivo [OUTRO].mp4');
    const { job, run } = jobFor(() => [m.photo, m.reel, m.carousel].map(IG.postItem), { history: hist });
    await run(folder);
    fs.writeFileSync(keep, 'x');
    hist.add({ key: 'instagram:OUTRO', title: 'de outra lista' });
    const trashed = [];
    const out = await job.forget(async (p) => {
      trashed.push(path.basename(p));
      fs.rmSync(p, { recursive: true, force: true });
    });
    assert.deepStrictEqual(out, { files: 4, entries: 3 });
    assert.deepStrictEqual(trashed.sort(), ['Carrossel_ foto, vídeo, foto · @autor [CARR1]', 'Uma foto · @autor [FOTO1]', 'Um reel · @autor [REEL1].mp4', 'Um reel · @autor [REEL1].txt'].sort());
    assert.ok(fs.existsSync(keep), 'files of other lists stay');
    assert.ok(hist.has('instagram:OUTRO') && !hist.has('instagram:REEL1'));
    job.reset();
    const s = await run(folder);
    assert.deepStrictEqual(s.groups[0].items.map((i) => i.status), ['done', 'done', 'done']);
  } finally {
    s3.close();
  }
});

test('when the estimate is bigger than the free space, it asks before downloading', { timeout: 60000 }, async () => {
  const s3 = await cdn();
  try {
    const m = media(s3.base);
    const asked = [];
    const no = jobFor(() => [m.reel, m.carousel].map(IG.postItem), { diskFree: () => 1000, confirmSpace: async (est) => (asked.push(est), false) });
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-v12-'));
    const s = await no.run(folder);
    assert.strictEqual(asked.length, 1);
    assert.ok(asked[0].remaining > 1000 && asked[0].free === 1000);
    assert.strictEqual(s.phase, 'stopped');
    assert.deepStrictEqual(s.groups[0].items.map((i) => i.status), ['pending', 'pending']);
    assert.strictEqual(s3.hits.length, 0, 'nothing was downloaded');
    // "Continuar de onde parou" downloads them.
    const r = await no.job.retry();
    assert.deepStrictEqual(r.groups[0].items.map((i) => i.status), ['done', 'done']);
    // Saying yes downloads at once; with room enough, nothing is asked.
    const yes = await jobFor(() => [m.photo].map(IG.postItem), { diskFree: () => 1000, confirmSpace: async () => true }).run(fs.mkdtempSync(path.join(os.tmpdir(), 'bx-v12-')));
    assert.strictEqual(yes.groups[0].items[0].status, 'done');
    let asked2 = 0;
    await jobFor(() => [m.photo].map(IG.postItem), { confirmSpace: async () => (asked2++, true) }).run(fs.mkdtempSync(path.join(os.tmpdir(), 'bx-v12-')));
    assert.strictEqual(asked2, 0);
  } finally {
    s3.close();
  }
});

test('YouTube lists get an estimate from the length of each video (and MP3 is much smaller)', async () => {
  const seen = {};
  for (const format of ['best', '720', 'mp3']) {
    const job = createJob({
      tools,
      diskFree: () => 1,
      confirmSpace: async (est) => ((seen[format] = est.remaining), false),
      resolvers: [async (link) => ({ link, title: 'Canal', platform: 'youtube', single: false, items: [{ id: 'aaaaaaaaaaa', platform: 'youtube', title: 'a', url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', duration: 600, status: 'pending' }, { id: 'bbbbbbbbbbb', platform: 'youtube', title: 'b', url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb', duration: 1200, status: 'pending' }] })],
    });
    await job.start({ links: 'https://www.youtube.com/@canal/videos', folder: fs.mkdtempSync(path.join(os.tmpdir(), 'bx-v12-')), format });
  }
  assert.strictEqual(seen.best, 1800 * 0.6e6);
  assert.strictEqual(seen['720'], 1800 * 0.25e6);
  assert.strictEqual(seen.mp3, 1800 * 0.03e6);
});

test('a video whose file address stopped working is fetched the usual way (yt-dlp)', { skip: process.env.BAIXADOR_TEST_YTDLP && process.env.BAIXADOR_TEST_SITE ? false : 'set BAIXADOR_TEST_YTDLP and BAIXADOR_TEST_SITE', timeout: 120000 }, async () => {
  const s3 = await cdn();
  try {
    const it = IG.postItem({ code: 'clip1', media_type: 2, video_duration: 3, caption: { text: 'clip' }, user, video_versions: [{ url: `${s3.base}/gone.mp4`, width: 720, height: 1280 }], ...img(s3.base, 'c') });
    it.url = `${process.env.BAIXADOR_TEST_SITE}/clip1.mp4`;
    const job = createJob({
      tools: { ensure: async () => ({ ytdlp: process.env.BAIXADOR_TEST_YTDLP, version: 'test', ffmpegLocation: null, jsRuntime: null }) },
      resolvers: [async (link) => ({ link, title: 'Coleção', platform: 'web', single: false, items: [it] })],
    });
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-v12-'));
    const s = await job.start({ links: 'https://www.instagram.com/pedro/saved/x/1/', folder, format: 'best' });
    assert.strictEqual(s.groups[0].items[0].status, 'done', s.log.join('\n'));
    assert.ok(s.log.some((l) => /tentando pelo yt-dlp/.test(l)));
  } finally {
    s3.close();
  }
});

test('YouTube asks "are you a robot?": the run stops at once, waits, and goes on from there', { skip: process.platform === 'win32' ? 'the fake yt-dlp is a script' : false, timeout: 60000 }, async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-bot-'));
  process.env.FAKE_YTDLP_STATE = stateDir;
  fs.writeFileSync(path.join(stateDir, 'bot-bbbbbbbbbbb'), '');
  const ids = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd'];
  const messages = [];
  const job = createJob({
    tools: { ensure: async () => ({ ytdlp: path.join(__dirname, 'fixtures', 'fake-ytdlp.cjs'), version: 'test', ffmpegLocation: null, jsRuntime: null }) },
    retryWaitMs: 100,
    onState: (s) => s.message && messages.push(s.message),
    resolvers: [async (link) => ({ link, title: 'Canal', platform: 'youtube', single: false, items: ids.map((id) => ({ id, platform: 'youtube', title: id, url: 'https://www.youtube.com/watch?v=' + id, duration: 30, status: 'pending' })) })],
  });
  const s = await job.start({ links: 'https://www.youtube.com/@canal/shorts', folder: fs.mkdtempSync(path.join(os.tmpdir(), 'bx-v12-')), format: 'best' });
  assert.deepStrictEqual(s.groups[0].items.map((i) => i.status), ['done', 'done', 'done', 'done'], s.log.join('\n'));
  const calls = fs.readFileSync(path.join(stateDir, 'calls.txt'), 'utf8').trim().split('\n');
  assert.strictEqual(calls.length, 2);
  assert.strictEqual(calls[1], 'bbbbbbbbbbb,ccccccccccc,ddddddddddd', 'went on from the video that was refused');
  assert.ok(messages.some((m) => /verificação de robô/.test(m)), messages.join(' | '));
  assert.strictEqual(s.message, '');

  // Still refused after three waits: it stops and leaves the rest for later, saying why.
  fs.writeFileSync(path.join(stateDir, 'bot-always-ccccccccccc'), '');
  const job2 = createJob({
    tools: { ensure: async () => ({ ytdlp: path.join(__dirname, 'fixtures', 'fake-ytdlp.cjs'), version: 'test', ffmpegLocation: null, jsRuntime: null }) },
    retryWaitMs: 50,
    resolvers: [async (link) => ({ link, title: 'Canal', platform: 'youtube', single: false, items: ids.map((id) => ({ id, platform: 'youtube', title: id, url: 'https://www.youtube.com/watch?v=' + id, duration: 30, status: 'pending' })) })],
  });
  const s2 = await job2.start({ links: 'https://www.youtube.com/@canal/shorts', folder: fs.mkdtempSync(path.join(os.tmpdir(), 'bx-v12-')), format: 'best' });
  assert.strictEqual(s2.phase, 'stopped');
  assert.deepStrictEqual(s2.groups[0].items.map((i) => i.status), ['done', 'done', 'pending', 'pending']);
  assert.match(s2.message, /Continuar de onde parou/);
});
