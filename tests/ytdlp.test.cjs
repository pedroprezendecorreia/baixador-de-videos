'use strict';
const test = require('node:test');
require('../src/main/i18n.cjs').setLang('pt'); // these checks compare the Portuguese texts
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Y = require('../src/main/ytdlp.cjs');

test('recognises the kinds of YouTube links Pedro pastes', () => {
  assert.deepStrictEqual(Y.classifyLink('https://www.youtube.com/@DesignFromHuman/shorts'), { url: 'https://www.youtube.com/@DesignFromHuman/shorts', platform: 'youtube', kind: 'tab', label: '@DesignFromHuman · Shorts' });
  assert.strictEqual(Y.classifyLink('https://www.youtube.com/@DesignFromHuman/videos').label, '@DesignFromHuman · Vídeos');
  assert.strictEqual(Y.classifyLink('https://www.youtube.com/@DesignFromHuman').kind, 'channel');
  assert.strictEqual(Y.classifyLink('https://www.youtube.com/playlist?list=PLJRXIx8DeooZNpJwVcUCBqSAVlNE7MB-b').kind, 'playlist');
  assert.strictEqual(Y.classifyLink('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123').kind, 'video');
  assert.strictEqual(Y.classifyLink('https://youtu.be/dQw4w9WgXcQ').kind, 'video');
  assert.strictEqual(Y.classifyLink('https://www.youtube.com/shorts/abcdefghijk').kind, 'video');
  assert.strictEqual(Y.classifyLink('youtube.com/@x/streams').label, '@x · Lives');
  assert.strictEqual(Y.classifyLink('olá mundo'), null);
  assert.strictEqual(Y.classifyLink(''), null);
});

test('splits pasted text into links, one per line or separated by commas, without repeats', () => {
  const text = 'https://www.youtube.com/@DesignFromHuman/shorts, https://www.youtube.com/@DesignFromHuman/videos, \n\nhttps://www.youtube.com/playlist?list=PLJRXIx8DeooZNpJwVcUCBqSAVlNE7MB-b\nhttps://www.youtube.com/@DesignFromHuman/shorts';
  const links = Y.splitLinks(text);
  assert.deepStrictEqual(links.map((l) => l.kind), ['tab', 'tab', 'playlist']);
});

test('a watch link only lists that video; playlists and tabs list everything', () => {
  assert.ok(Y.listArgs('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1').includes('--no-playlist'));
  assert.ok(!Y.listArgs('https://www.youtube.com/playlist?list=PL1').includes('--no-playlist'));
  assert.ok(Y.listArgs('https://www.youtube.com/@x/videos').includes('--flat-playlist'));
});

test('a channel home lists its tabs, which are opened in turn', () => {
  assert.ok(Y.isNestedList({ _type: 'url', ie_key: 'YoutubeTab', url: 'https://www.youtube.com/@x/videos' }));
  assert.ok(Y.isNestedList({ _type: 'url', url: 'https://www.youtube.com/@x/shorts' }));
  assert.ok(!Y.isNestedList({ _type: 'url', ie_key: 'Youtube', id: 'dQw4w9WgXcQ', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }));
  assert.ok(!Y.isNestedList({ _type: 'url', ie_key: 'Youtube', id: 'abcdefghijk', url: 'https://www.youtube.com/shorts/abcdefghijk' }));
});

test('flat entries become list items; upcoming and live ones are skipped', () => {
  const a = Y.toItem({ id: 'dQw4w9WgXcQ', title: 'T', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', duration: 12 });
  assert.strictEqual(a.status, 'pending');
  assert.strictEqual(a.thumb, 'https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg');
  assert.strictEqual(Y.toItem({ id: 'abcdefghijk', live_status: 'is_upcoming' }).status, 'skipped');
  assert.strictEqual(Y.toItem({ id: 'abcdefghijk' }).url, 'https://www.youtube.com/watch?v=abcdefghijk');
});

test('folder names are safe on Windows', () => {
  assert.strictEqual(Y.safeName('DesignFromHuman - Shorts'), 'DesignFromHuman - Shorts');
  assert.strictEqual(Y.safeName('a/b:c*d?"e"<f>|g.'), 'a_b_c_d__e__f__g');
  assert.strictEqual(Y.safeName('CON'), '_CON');
  assert.strictEqual(Y.safeName('   '), 'Vídeos');
});

test('download arguments ask for MP4 (or MP3), name files with the video id, and print what we parse', () => {
  const a = Y.downloadArgs({ batchFile: 'b.txt', folder: 'C:\\V', format: '720', ffmpegLocation: 'C:\\ff', jsRuntime: 'C:\\app.exe' });
  const s = a.join(' ');
  assert.match(s, /--js-runtimes node:C:\\app\.exe/);
  assert.match(s, /--ffmpeg-location C:\\ff/);
  assert.match(s, /res:720/);
  assert.match(s, /--merge-output-format mp4/);
  assert.match(s, /\[%\(id\)s\]\.%\(ext\)s/);
  assert.ok(!a.includes('--force-overwrites'));
  assert.ok(Y.downloadArgs({ batchFile: 'b', folder: 'f', overwrite: true }).includes('--force-overwrites'));
  assert.match(Y.downloadArgs({ batchFile: 'b', folder: 'f', format: 'mp3' }).join(' '), /-x --audio-format mp3/);
});

test('reads progress, start, done and error lines', () => {
  assert.deepStrictEqual(Y.parseLine('BXPROG dQw4w9WgXcQ NA 1048576 4194304 NA 524288.5 6 "C:\\\\V\\\\a b [dQw4w9WgXcQ].f137.mp4"'), {
    type: 'progress', id: 'dQw4w9WgXcQ', list: null, downloaded: 1048576, total: 4194304, speed: 524288.5, eta: 6, filename: 'C:\\V\\a b [dQw4w9WgXcQ].f137.mp4',
  });
  assert.strictEqual(Y.parseLine('BXPROG x NA 10 NA 100 NA NA "f"').total, 100);
  assert.strictEqual(Y.parseLine('BXPROG 3301 DAbCdEf NA NA NA NA NA "f"').list, 'DAbCdEf');
  assert.deepStrictEqual(Y.parseLine('BXSTART dQw4w9WgXcQ NA 137+140'), { type: 'start', id: 'dQw4w9WgXcQ', list: null, parts: 2 });
  assert.deepStrictEqual(Y.parseLine('BXSTART dQw4w9WgXcQ NA 18'), { type: 'start', id: 'dQw4w9WgXcQ', list: null, parts: 1 });
  assert.deepStrictEqual(Y.parseLine('BXDONE dQw4w9WgXcQ NA "C:\\\\V\\\\a [dQw4w9WgXcQ].mp4"'), { type: 'done', id: 'dQw4w9WgXcQ', list: null, file: 'C:\\V\\a [dQw4w9WgXcQ].mp4' });
  assert.deepStrictEqual(Y.parseLine('ERROR: [youtube] dQw4w9WgXcQ: Private video. Sign in if you\'ve been granted access to this video'), { type: 'error', id: 'dQw4w9WgXcQ', message: 'Private video. Sign in if you\'ve been granted access to this video' });
  assert.strictEqual(Y.parseLine('ERROR: unable to download video data: HTTP Error 403: Forbidden').id, null);
  assert.strictEqual(Y.parseLine('[Merger] Merging formats into "x.mp4"').type, 'postprocess');
  assert.strictEqual(Y.parseLine('[youtube] Extracting URL'), null);
});

test('recognises Instagram posts, reels, saved collections and profiles', () => {
  assert.strictEqual(Y.classifyLink('https://www.instagram.com/reel/DAbCdEf123/').kind, 'video');
  assert.strictEqual(Y.classifyLink('https://www.instagram.com/p/DAbCdEf123/?img_index=1').label, 'Instagram · Post');
  assert.strictEqual(Y.classifyLink('https://www.instagram.com/pedro/saved/referencias/17890000000000000/').label, 'Instagram · Coleção referencias');
  assert.strictEqual(Y.classifyLink('https://www.instagram.com/pedro/saved/all-posts/').kind, 'ig-collection');
  assert.strictEqual(Y.classifyLink('https://www.instagram.com/pedro/').kind, 'ig-profile');
  assert.strictEqual(Y.classifyLink('instagram.com/reel/abc').platform, 'instagram');
});

test('common errors are explained in Portuguese', () => {
  assert.strictEqual(Y.friendlyError('Private video. Sign in if...'), 'O vídeo é privado');
  assert.strictEqual(Y.friendlyError("Sign in to confirm you’re not a bot. Use --cookies"), 'O YouTube pediu verificação de robô. Espere uns minutos e tente de novo.');
  assert.strictEqual(Y.friendlyError('Join this channel to get access to members-only content'), 'Só para membros do canal');
  assert.strictEqual(Y.friendlyError('unable to download video data: HTTP Error 403: Forbidden'), 'O YouTube recusou o download (erro 403). Tente de novo.');
  assert.strictEqual(Y.friendlyError('Video unavailable'), 'Vídeo indisponível');
});

test('finds videos already in a folder by the id in their name, ignoring partial files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bx-'));
  fs.writeFileSync(path.join(dir, 'Um vídeo [dQw4w9WgXcQ].mp4'), '');
  fs.writeFileSync(path.join(dir, 'Outro [abcdefghijk].mp4.part'), '');
  fs.writeFileSync(path.join(dir, 'Outro [abcdefghijk].f137.mp4'), '');
  fs.writeFileSync(path.join(dir, 'Musica [zzzzzzzzzzz].mp3'), '');
  assert.deepStrictEqual([...Y.existingIds(dir)].sort(), ['dQw4w9WgXcQ', 'zzzzzzzzzzz']);
  assert.deepStrictEqual([...Y.existingIds(path.join(dir, 'nope'))], []);
});
