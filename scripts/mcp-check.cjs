'use strict';
// Talks to the real program the way Claude Code / Codex do: starts `<exe> --mcp` over stdio
// (which opens the program by itself), downloads a link through the AI tools and checks the
// result. Used by the automated checks on Windows.
//
//   node scripts/mcp-check.cjs --exe <BaixadorDeVideos.exe> [--app <dir, when exe is electron>]
//     --link http://127.0.0.1:8766/clip2.mp4 --list http://127.0.0.1:8766/lista.html --out dir
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

const args = {};
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
const out = path.resolve(args.out || 'mcp-check');
fs.mkdirSync(out, { recursive: true });
const folder = path.join(out, 'Videos');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const parse = (r) => {
  if (r.isError) throw new Error(r.content[0].text);
  return JSON.parse(r.content[0].text);
};
const problems = [];
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) problems.push(what);
};

(async () => {
  const c = new Client({ name: 'mcp-check', version: '1.0.0' });
  const started = Date.now();
  await c.connect(
    new StdioClientTransport({
      command: path.resolve(args.exe),
      args: [...(args.app ? [path.resolve(args.app)] : []), '--mcp'],
      env: { ...process.env, BAIXADOR_USER_DATA: path.join(out, 'userdata') },
      stderr: 'inherit',
    }),
  );
  console.log(`connected in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  check(c.getServerVersion().name === 'baixador-de-videos', 'server name');
  const tools = (await c.listTools()).tools.map((t) => t.name);
  check(tools.length === 7, 'seven tools: ' + tools.join(', '));
  if (args.list) {
    const l = parse(await c.callTool({ name: 'listar_videos', arguments: { link: args.list } }));
    check(l[0] && l[0].total === 3, 'listar_videos found 3: ' + JSON.stringify(l).slice(0, 300));
  }
  const ig = await c.callTool({ name: 'instagram_colecoes', arguments: {} });
  check(ig.isError && /not connected|não está conectado|no está conectado/.test(ig.content[0].text), 'instagram_colecoes asks to connect');
  const r = parse(await c.callTool({ name: 'baixar', arguments: { links: [args.link], pasta: folder, formato: 'best' } }));
  check(typeof r.pedido === 'number', 'baixar queued: ' + JSON.stringify(r));
  let st;
  for (let i = 0; i < 600; i++) {
    await sleep(1000);
    st = parse(await c.callTool({ name: 'status', arguments: {} }));
    if (st.ultimos_pedidos && st.ultimos_pedidos.some((p) => p.pedido === r.pedido)) break;
  }
  console.log('status: ' + JSON.stringify(st));
  const fin = st.ultimos_pedidos.find((p) => p.pedido === r.pedido);
  check(fin && fin.fase === 'done' && fin.prontos === 1, 'download finished with 1 video');
  const files = fs.existsSync(folder) ? fs.readdirSync(folder) : [];
  check(files.some((f) => /\.mp4$/.test(f)), 'file in folder: ' + files.join(', '));
  const h = parse(await c.callTool({ name: 'historico', arguments: {} }));
  check(h.length === 1 && h[0].link, 'historico has it');
  // Asking again skips it: it is in the history.
  const r2 = parse(await c.callTool({ name: 'baixar', arguments: { links: [args.link], pasta: folder } }));
  for (let i = 0; i < 120; i++) {
    await sleep(1000);
    st = parse(await c.callTool({ name: 'status', arguments: {} }));
    if (st.ultimos_pedidos.some((p) => p.pedido === r2.pedido)) break;
  }
  const fin2 = st.ultimos_pedidos.find((p) => p.pedido === r2.pedido);
  check(fin2 && fin2.ja_baixados === 1 && fin2.prontos === 0, 'second request skipped it (history)');
  await c.close();
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({ problems, status: st }, null, 2));
  if (problems.length) {
    console.log('PROBLEMS: ' + problems.join('; '));
    process.exit(1);
  }
  console.log('mcp-check passed');
  process.exit(0);
})().catch((e) => {
  console.error('mcp-check crashed: ' + (e && e.stack));
  process.exit(1);
});
