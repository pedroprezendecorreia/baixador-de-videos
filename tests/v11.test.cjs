'use strict';
// History, Instagram saved collections (with a pretend Instagram) and the MCP server + bridge.
const test = require('node:test');
require('../src/main/i18n.cjs').setLang('pt'); // these checks compare the Portuguese texts
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHistory, historyKey } = require('../src/main/history.cjs');
const IG = require('../src/main/instagram.cjs');
const { startMcpServer } = require('../src/main/mcp.cjs');

// ---- history ---------------------------------------------------------------------------------
test('history keys are the same for every way of writing a video link', () => {
  assert.strictEqual(historyKey({ id: 'dQw4w9WgXcQ', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }), 'youtube:dQw4w9WgXcQ');
  assert.strictEqual(historyKey({ id: 'x', url: 'https://youtu.be/dQw4w9WgXcQ' }), 'youtube:dQw4w9WgXcQ');
  assert.strictEqual(historyKey({ id: 'abc', url: 'https://www.youtube.com/shorts/abcdefghijk' }), 'youtube:abcdefghijk');
  assert.strictEqual(historyKey({ platform: 'instagram', id: 'C1', url: 'https://www.instagram.com/reel/DAbC_d-1/' }), 'instagram:DAbC_d-1');
  assert.strictEqual(historyKey({ id: 'C1', url: 'https://www.instagram.com/pedro/p/DAbC/' }), 'instagram:DAbC');
  assert.strictEqual(historyKey({ id: 'clip1', url: 'http://127.0.0.1/clip1.mp4' }), 'web:http://127.0.0.1/clip1.mp4');
});

test('history remembers downloads across restarts, searches, removes and clears', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bx-h-')), 'sub', 'historico.jsonl');
  let h = createHistory(file);
  assert.strictEqual(h.count(), 0);
  assert.ok(h.add({ key: 'youtube:a', title: 'Canção de verão', url: 'u1', group: 'Canal X' }));
  assert.ok(!h.add({ key: 'youtube:a', title: 'repetido' }));
  h.add({ key: 'instagram:B', title: 'Reel', url: 'u2' });
  h = createHistory(file); // a new start of the program
  assert.ok(h.has('youtube:a') && h.has('instagram:B'));
  assert.deepStrictEqual(h.list().map((e) => e.key), ['instagram:B', 'youtube:a']);
  assert.deepStrictEqual(h.list({ query: 'CANCAO' }).map((e) => e.key), ['youtube:a']);
  assert.deepStrictEqual(h.list({ query: 'canal x' }).map((e) => e.key), ['youtube:a']);
  fs.appendFileSync(file, 'linha quebrada\n');
  h = createHistory(file);
  assert.strictEqual(h.count(), 2);
  assert.ok(h.remove('youtube:a'));
  assert.ok(!createHistory(file).has('youtube:a'));
  h.clear();
  assert.strictEqual(createHistory(file).count(), 0);
});

// ---- Instagram --------------------------------------------------------------------------------
const media = (code, o = {}) => ({ code, media_type: 2, product_type: 'clips', video_duration: 12.4, caption: { text: `Legenda ${code}` }, user: { username: 'autor', is_private: false }, image_versions2: { candidates: [{ url: `https://scontent.cdninstagram.com/${code}.jpg` }] }, ...o });

function fakeInstagram() {
  const calls = [];
  const pages = {
    '/api/v1/collections/list/': { items: [{ collection_id: '111', collection_name: 'Referências', collection_media_count: 3, collection_type: 'MEDIA', cover_media: { image_versions2: { candidates: [{ url: 'c.jpg' }] } } }, { collection_id: 'ALL_MEDIA_AUTO_COLLECTION', collection_type: 'ALL_MEDIA_AUTO_COLLECTION', collection_name: 'All posts', collection_media_count: 9 }], more_available: false, status: 'ok' },
    '/api/v1/feed/collection/111/posts/': { items: [{ media: media('AAA') }, { media: media('BBB', { media_type: 1, product_type: 'feed' }) }], more_available: true, next_max_id: 'p2', status: 'ok' },
    '/api/v1/feed/collection/111/posts/?max_id=p2': { items: [{ media: media('CCC', { media_type: 8, product_type: 'carousel_container', carousel_media: [{ media_type: 1 }, { media_type: 2 }] }) }, { media: media('AAA') }, { media: media('DDD', { user: { username: 'priv', is_private: true } }) }], more_available: false, status: 'ok' },
    '/api/v1/feed/saved/posts/': { items: [{ media: media('EEE') }], more_available: false, status: 'ok' },
    '/api/v1/users/42/info/': { user: { username: 'pedro' }, status: 'ok' },
  };
  const getJson = async (url, headers) => {
    const u = new URL(url);
    const key = u.pathname + u.search;
    calls.push({ key, headers });
    if (u.pathname === '/api/v1/collections/list/') return pages[u.pathname];
    if (pages[key]) return pages[key];
    return { status: 'fail', message: 'login_required' };
  };
  return { calls, ig: IG.createInstagram({ getJson, getCsrf: async () => 'tok', getUserId: async () => '42', pause: [0, 0] }) };
}

test('reads the saved collections, "Todos os salvos" first, with the site\'s own headers', async () => {
  const { ig, calls } = fakeInstagram();
  const list = await ig.collections();
  assert.deepStrictEqual(list.map((c) => [c.id, c.name, c.count]), [['ALL_MEDIA_AUTO_COLLECTION', 'Todos os salvos', 9], ['111', 'Referências', 3]]);
  assert.strictEqual(list[1].cover, 'c.jpg');
  assert.strictEqual(calls[0].headers['X-CSRFToken'], 'tok');
  assert.strictEqual(calls[0].headers['X-IG-App-ID'], '936619743392459');
  assert.deepStrictEqual(await ig.me(), { id: '42', username: 'pedro' });
});

test('a collection link becomes its posts, page by page, without repeats; photos and private profiles come with their files', async () => {
  const { ig } = fakeInstagram();
  const link = IG.collectionLink('pedro', { id: '111', name: 'Referências' });
  assert.strictEqual(link, 'https://www.instagram.com/pedro/saved/refer%C3%AAncias/111/');
  assert.deepStrictEqual(IG.parseCollectionLink(link), { id: '111', name: 'referências', user: 'pedro' });
  let found = 0;
  const g = await ig.resolve(link, { onFound: (n) => (found += n) });
  assert.strictEqual(g.title, 'Instagram - Referências');
  assert.strictEqual(found, 4);
  assert.deepStrictEqual(g.items.map((i) => [i.id, i.status, i.kind]), [['AAA', 'pending', 'video'], ['BBB', 'pending', 'gallery'], ['CCC', 'pending', 'video'], ['DDD', 'skipped', 'video']]);
  // Without the video's address (as in these fakes) a video post goes through yt-dlp.
  assert.deepStrictEqual(g.items.map((i) => i.files.length), [0, 1, 0, 0]);
  assert.deepStrictEqual(g.items.map((i) => i.oldSkip), [false, true, false, true]);
  assert.strictEqual(g.items[0].url, 'https://www.instagram.com/reel/AAA/');
  assert.strictEqual(g.items[2].url, 'https://www.instagram.com/p/CCC/');
  assert.strictEqual(g.items[0].duration, 12);
  assert.match(g.items[0].title, /Legenda AAA · @autor/);
  const all = await ig.resolve(IG.collectionLink('pedro', { id: IG.ALL }));
  assert.deepStrictEqual(all.items.map((i) => i.id), ['EEE']);
  assert.strictEqual(await ig.resolve('https://www.youtube.com/@x'), null);
  assert.strictEqual(await ig.resolve('https://www.instagram.com/reel/AAA/'), null);
});

test('an expired Instagram session asks to connect again', async () => {
  const ig = IG.createInstagram({ getJson: async () => ({ status: 'fail', message: 'login_required', require_login: true }), getUserId: async () => '1', pause: [0, 0] });
  await assert.rejects(ig.collections(), (e) => e.code === 'login' && /Conectar Instagram/.test(e.message));
  assert.strictEqual(await ig.me(), null);
});

test('when Instagram retires the addresses, collections come from the "Salvos" page and posts from the saved feed', async () => {
  const calls = [];
  const gone = { status: 'fail', message: 'not_found', gone: true };
  const getJson = async (url) => {
    const u = new URL(url);
    calls.push(u.pathname + u.search);
    if (u.pathname === '/api/v1/collections/list/' || u.pathname.startsWith('/api/v1/feed/collection/')) return gone;
    if (u.pathname === '/api/v1/feed/saved/posts/' && !u.search)
      return { items: [{ media: media('AAA'), saved_collection_ids: ['111'] }, { media: media('BBB'), saved_collection_ids: ['222'] }], more_available: true, next_max_id: 'p2', status: 'ok' };
    if (u.search === '?max_id=p2') return { items: [{ media: { ...media('CCC'), saved_collection_ids: ['222', '111'] } }, { media: media('DDD') }], more_available: false, status: 'ok' };
    return { status: 'fail', message: 'login_required' };
  };
  let asked = null;
  const ig = IG.createInstagram({
    getJson,
    getUserId: async () => '42',
    getUsername: async () => 'pedro',
    readSavedPage: async (user) => {
      asked = user;
      return [
        { href: '/pedro/saved/all-posts/', text: 'Todas as publicações', cover: null },
        { href: '/pedro/saved/refer%C3%AAncias/111/', text: 'Referências\n', cover: 'r.jpg' },
        { href: '/pedro/saved/receitas-boas/222/', text: '', cover: null },
        { href: '/pedro/saved/refer%C3%AAncias/111/', text: 'Referências', cover: 'r.jpg' },
      ];
    },
    pause: [0, 0],
  });
  assert.deepStrictEqual(await ig.me(), { id: '42', username: 'pedro' });
  const list = await ig.collections();
  assert.strictEqual(asked, 'pedro');
  assert.deepStrictEqual(list.map((c) => [c.id, c.name, c.cover]), [['ALL_MEDIA_AUTO_COLLECTION', 'Todos os salvos', null], ['111', 'Referências', 'r.jpg'], ['222', 'receitas boas', null]]);
  const posts = await ig.collectionPosts('111');
  assert.deepStrictEqual(posts.map((p) => p.id), ['AAA', 'CCC']);
  assert.deepStrictEqual((await ig.collectionPosts(IG.ALL)).map((p) => p.id), ['AAA', 'BBB', 'CCC', 'DDD']);
  assert.ok(!calls.some((c) => c.includes('/users/')), 'never asks the user info address');
});

// ---- MCP --------------------------------------------------------------------------------------
function fakeApi() {
  const calls = [];
  return {
    calls,
    api: {
      listVideos: async (link, limit) => [{ grupo: 'G', total: 3, videos: [{ titulo: 'a', link }].slice(0, limit) }],
      enqueue: (r) => (calls.push(r), { pedido: 7, links: r.links, situacao: 'começou agora' }),
      status: () => ({ fase: 'downloading', prontos: 1, total: 3 }),
      stop: (c) => ({ parado: true, pedidos_cancelados: c ? 2 : 0 }),
      igCollections: async () => [{ nome: 'Referências', id: '111', itens: 3 }],
      igCollectionLink: async (n) => {
        if (n === 'nada') throw new Error('Não achei a coleção "nada"');
        return 'https://www.instagram.com/pedro/saved/x/111/';
      },
      history: (q, l) => [{ titulo: 'v', busca: q, limite: l }],
    },
  };
}

async function client(url) {
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const c = new Client({ name: 'teste', version: '1.0.0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(url)));
  return c;
}
const parse = (r) => JSON.parse(r.content[0].text);

test('the MCP server offers the seven tools and runs them through the program', async () => {
  const { api, calls } = fakeApi();
  const seen = [];
  const srv = await startMcpServer({ api, port: 0 + 47911, version: '9.9.9', onCall: (n) => seen.push(n) });
  try {
    const c = await client(srv.url);
    assert.strictEqual(c.getServerVersion().name, 'baixador-de-videos');
    assert.match(c.getInstructions(), /histórico/);
    const tools = (await c.listTools()).tools.map((t) => t.name).sort();
    assert.deepStrictEqual(tools, ['baixar', 'historico', 'instagram_baixar_colecao', 'instagram_colecoes', 'listar_videos', 'parar', 'status']);
    const r = parse(await c.callTool({ name: 'baixar', arguments: { links: ['https://youtu.be/dQw4w9WgXcQ'], formato: 'mp3', baixar_de_novo: true } }));
    assert.strictEqual(r.pedido, 7);
    assert.deepStrictEqual(calls[0], { links: ['https://youtu.be/dQw4w9WgXcQ'], format: 'mp3', folder: undefined, subfolders: undefined, redownload: true, limit: undefined, source: 'IA' });
    assert.strictEqual(parse(await c.callTool({ name: 'status', arguments: {} })).prontos, 1);
    assert.strictEqual(parse(await c.callTool({ name: 'parar', arguments: { limpar_fila: true } })).pedidos_cancelados, 2);
    assert.strictEqual(parse(await c.callTool({ name: 'listar_videos', arguments: { link: 'L', limite: 1 } }))[0].videos.length, 1);
    assert.strictEqual(parse(await c.callTool({ name: 'historico', arguments: { busca: 'x' } }))[0].limite, 50);
    await c.callTool({ name: 'instagram_baixar_colecao', arguments: { colecao: 'Referências' } });
    assert.deepStrictEqual(calls[1].links, ['https://www.instagram.com/pedro/saved/x/111/']);
    const bad = await c.callTool({ name: 'instagram_baixar_colecao', arguments: { colecao: 'nada' } });
    assert.ok(bad.isError);
    assert.match(bad.content[0].text, /Não achei/);
    const invalid = await c.callTool({ name: 'baixar', arguments: { links: [], formato: '4k' } });
    assert.ok(invalid.isError);
    assert.deepStrictEqual(seen.slice(0, 3), ['baixar', 'status', 'parar']);
    await c.close();
  } finally {
    await srv.close();
  }
});

test('the MCP server answers only this computer, never a web page', async () => {
  const { api } = fakeApi();
  const srv = await startMcpServer({ api, port: 47912 });
  try {
    const health = await fetch('http://127.0.0.1:47912/health').then((r) => r.json());
    assert.strictEqual(health.app, 'baixador-de-videos');
    const http = require('node:http');
    const status = (headers) =>
      new Promise((resolve) => {
        const req = http.request({ host: '127.0.0.1', port: 47912, path: '/mcp', method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, (res) => {
          res.resume();
          resolve(res.statusCode);
        });
        req.end('{}');
      });
    assert.strictEqual(await status({ host: 'evil.example:47912' }), 403);
    assert.strictEqual(await status({ origin: 'https://evil.example' }), 403);
    assert.strictEqual((await fetch('http://127.0.0.1:47912/mcp')).status, 405);
    await assert.rejects(startMcpServer({ api, port: 47912 }), /EADDRINUSE/);
  } finally {
    await srv.close();
  }
});

test('the stdio bridge (what "--mcp" runs) passes Claude/Codex requests to the open program', async () => {
  const { api } = fakeApi();
  const srv = await startMcpServer({ api, port: 47913 });
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
  const c = new Client({ name: 'teste', version: '1.0.0' });
  try {
    await c.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(__dirname, '..', 'src', 'mcp', 'bridge.cjs')], env: { ...process.env, BAIXADOR_MCP_PORT: '47913' }, stderr: 'pipe' }));
    assert.strictEqual((await c.listTools()).tools.length, 7);
    assert.strictEqual(parse(await c.callTool({ name: 'status', arguments: {} })).fase, 'downloading');
  } finally {
    await c.close();
    await srv.close();
  }
  // With the program closed (and no way to open it) the AI gets a clear message.
  const c2 = new Client({ name: 'teste', version: '1.0.0' });
  await assert.rejects(
    c2.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(__dirname, '..', 'src', 'mcp', 'bridge.cjs')], env: { ...process.env, BAIXADOR_MCP_PORT: '47914' }, stderr: 'pipe' })),
    /não está aberto/,
  );
  await c2.close().catch(() => {});
});
