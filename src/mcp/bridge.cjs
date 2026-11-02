'use strict';
// stdio ⇄ HTTP bridge for the program's MCP server, for apps that start MCP servers as a
// command (Claude Desktop, Claude Code, Codex): `BaixadorDeVideos.exe --mcp`.
// Runs as plain Node (the program's own exe with ELECTRON_RUN_AS_NODE). If the program is not
// open, it opens it (minimized) and waits for the server.
const http = require('node:http');
const { spawn } = require('node:child_process');

const PORT = Number(process.env.BAIXADOR_MCP_PORT || 47890);
const APP = process.env.BAIXADOR_APP_EXE || null;
const APP_ARGS = process.env.BAIXADOR_APP_ARGS ? JSON.parse(process.env.BAIXADOR_APP_ARGS) : [];
const log = (m) => process.stderr.write(`[baixador-mcp] ${m}\n`);

function post(body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/mcp', method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'content-length': Buffer.byteLength(body) } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, type: String(res.headers['content-type'] || ''), body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

function health() {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/health', timeout: 1500 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

let starting = null;
async function ensureApp() {
  if (await health()) return true;
  if (!APP) return false;
  if (!starting) {
    starting = (async () => {
      log('abrindo o Baixador de Vídeos');
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      const child = spawn(APP, [...APP_ARGS, '--minimized'], { detached: true, stdio: 'ignore', env, windowsHide: false });
      child.unref();
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 500));
        if (await health()) return true;
      }
      return false;
    })().finally(() => {
      starting = null;
    });
  }
  return starting;
}

function write(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function errorFor(msg, text) {
  if (msg && msg.id !== undefined && msg.id !== null) write({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: text } });
}

async function handle(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await post(line);
      if (r.status === 202 || !r.body) return;
      if (r.type.includes('text/event-stream')) {
        for (const l of r.body.split(/\r?\n/)) if (l.startsWith('data:')) process.stdout.write(l.slice(5).trim() + '\n');
        return;
      }
      process.stdout.write(r.body.trim() + '\n');
      return;
    } catch (err) {
      if (attempt === 0 && (await ensureApp())) continue;
      errorFor(msg, 'O Baixador de Vídeos não está aberto e não deu para abrir: ' + err.message);
      return;
    }
  }
}

let queue = Promise.resolve();
let pending = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  pending += chunk;
  const lines = pending.split('\n');
  pending = lines.pop();
  for (const l of lines) if (l.trim()) queue = queue.then(() => handle(l.trim()));
});
process.stdin.on('end', () => queue.then(() => process.exit(0)));
