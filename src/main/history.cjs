'use strict';
// Everything ever downloaded, so a new run (or a request from the AI) never downloads the same
// video twice, even after the file was moved or deleted. One JSON object per line.
const fs = require('node:fs');
const path = require('node:path');

/** "youtube:<id>", "instagram:<post code>", or "web:<address>" for anything else. */
function historyKey(item) {
  const url = String(item.url || '');
  if (item.platform === 'instagram' || /instagram\.com/.test(url)) {
    const m = /instagram\.com\/(?:[^/]+\/)?(?:p|reel|reels|tv)\/([\w-]+)/.exec(url);
    return 'instagram:' + (m ? m[1] : item.id);
  }
  if (item.platform === 'youtube' || /youtube\.com|youtu\.be/.test(url)) {
    if (/^[\w-]{11}$/.test(String(item.id))) return 'youtube:' + item.id;
    const m = /(?:v=|youtu\.be\/|shorts\/)([\w-]{11})/.exec(url);
    if (m) return 'youtube:' + m[1];
  }
  return 'web:' + (url || item.id);
}

function createHistory(file) {
  let keys = null;
  let entries = null;

  function load() {
    if (keys) return;
    keys = new Set();
    entries = [];
    let text = '';
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      return;
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (e && e.key && !keys.has(e.key)) {
          keys.add(e.key);
          entries.push(e);
        }
      } catch {}
    }
  }

  function has(key) {
    load();
    return keys.has(key);
  }

  function add(e) {
    load();
    if (!e.key || keys.has(e.key)) return false;
    const entry = { key: e.key, title: e.title || '', url: e.url || '', file: e.file || '', group: e.group || '', at: new Date().toISOString() };
    keys.add(entry.key);
    entries.push(entry);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(entry) + '\n');
    return true;
  }

  /** Newest first; `query` matches title, address, key or group, ignoring case and accents. */
  function list({ query = '', limit = 200 } = {}) {
    load();
    const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const q = norm(query);
    const out = [];
    for (let i = entries.length - 1; i >= 0 && out.length < limit; i--) {
      const e = entries[i];
      if (!q || norm(`${e.title} ${e.url} ${e.key} ${e.group}`).includes(q)) out.push(e);
    }
    return out;
  }

  function count() {
    load();
    return entries.length;
  }

  function remove(key) {
    load();
    if (!keys.has(key)) return false;
    keys.delete(key);
    entries = entries.filter((e) => e.key !== key);
    rewrite();
    return true;
  }

  function get(key) {
    load();
    return keys.has(key) ? entries.find((e) => e.key === key) || null : null;
  }

  /** Forgets several at once (one rewrite of the file). */
  function removeMany(list) {
    load();
    const drop = new Set(list.filter((k) => keys.has(k)));
    if (!drop.size) return 0;
    for (const k of drop) keys.delete(k);
    entries = entries.filter((e) => !drop.has(e.key));
    rewrite();
    return drop.size;
  }

  function clear() {
    keys = new Set();
    entries = [];
    rewrite();
  }

  function rewrite() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : ''));
  }

  return { has, add, get, list, count, remove, removeMany, clear, file };
}

module.exports = { createHistory, historyKey };
