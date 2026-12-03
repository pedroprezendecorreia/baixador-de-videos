'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../src/main/i18n.cjs');
const { compareVersions } = require('../src/main/updater.cjs');

test('English, Portuguese and Spanish have the same texts', () => {
  const keys = Object.keys(L.STRINGS.en).sort();
  for (const code of ['pt', 'es']) assert.deepStrictEqual(Object.keys(L.STRINGS[code]).sort(), keys, code);
  for (const code of ['en', 'pt', 'es']) for (const [k, v] of Object.entries(L.STRINGS[code])) assert.ok(v.trim(), `${code} ${k} is empty`);
});

test('every text the code asks for exists', () => {
  const src = path.join(__dirname, '..', 'src');
  const files = ['main/main.cjs', 'main/job.cjs', 'main/ytdlp.cjs', 'main/accounts.cjs', 'main/instagram.cjs', 'main/tools.cjs', 'renderer/app.js', 'renderer/index.html'];
  const used = new Set();
  for (const f of files) {
    const text = fs.readFileSync(path.join(src, f), 'utf8');
    // A key ending in "." is completed at run time (listed below).
    for (const m of text.matchAll(/\bt\('([\w.]*\w)'/g)) used.add(m[1]);
    for (const m of text.matchAll(/\btn\('([\w.]*\w)'/g)) used.add(m[1] + '.one').add(m[1] + '.other');
    for (const m of text.matchAll(/data-i18n(?:-\w+)?="([\w.]+)"/g)) used.add(m[1]);
  }
  for (const k of ['login.title.instagram', 'login.title.youtube', 'ai.hint.claudeCode', 'ai.hint.claudeDesktop', 'ai.hint.codex', 'dl.fromAi']) used.add(k);
  const missing = [...used].filter((k) => !(k in L.STRINGS.en));
  assert.deepStrictEqual(missing, []);
});

test('English is the default; the choice switches every text', () => {
  assert.strictEqual(L.getLang(), 'en');
  assert.strictEqual(L.t('form.start'), 'Download all');
  assert.strictEqual(L.tn('n.video', 1), '1 video');
  assert.strictEqual(L.setLang('es'), 'es');
  assert.strictEqual(L.tn('n.video', 3), '3 videos');
  assert.strictEqual(L.t('dl.progress', { pos: 2, total: 5 }), 'Descargando 2 de 5');
  assert.strictEqual(L.setLang('pt'), 'pt');
  assert.strictEqual(L.t('form.start'), 'Baixar tudo');
  assert.strictEqual(L.setLang('xx'), 'en'); // unknown falls back to English
});

test('versions compare by number, not by text', () => {
  assert.strictEqual(compareVersions('1.3.0', '1.2.1'), 1);
  assert.strictEqual(compareVersions('v1.2.10', '1.2.9'), 1);
  assert.strictEqual(compareVersions('1.2.1', '1.2.1'), 0);
  assert.strictEqual(compareVersions('1.2.1', '1.3.0'), -1);
});
