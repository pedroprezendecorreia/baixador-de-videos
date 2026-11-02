'use strict';
// The program's MCP server, so Claude and Codex can list and download videos through it. It
// listens only on this computer (127.0.0.1) while the program is open. Every request it gets
// goes through `api`, the same actions the window uses, so downloads show up in the window.
const http = require('node:http');
const { z } = require('zod');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');

const DEFAULT_PORT = 47890;
const FORMAT = z.enum(['best', '1080', '720', 'mp3']).optional().describe('best = MP4 na melhor qualidade (padrão), 1080 ou 720 = MP4 até essa altura, mp3 = só o áudio');

const INSTRUCTIONS = `Baixador de Vídeos: baixa vídeos do YouTube (vídeo, canal, aba /videos ou /shorts, playlist) e do Instagram (post, reel, coleções salvas do usuário) para uma pasta no computador do usuário.
- Use listar_videos para ver o que um link tem antes de baixar, se precisar.
- baixar coloca o pedido numa fila e volta na hora; acompanhe com status. O usuário vê o progresso na janela do programa.
- Vídeos já baixados antes ficam no histórico e são pulados automaticamente (veja historico).
- Coleções salvas do Instagram precisam que o usuário tenha conectado o Instagram no programa; os vídeos em si são baixados sem a conta.`;

function text(obj) {
  return { content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }] };
}
function fail(err) {
  return { content: [{ type: 'text', text: 'Erro: ' + (err && err.message ? err.message : String(err)) }], isError: true };
}
const wrap = (name, fn, onCall) => async (args) => {
  try {
    const out = await fn(args || {});
    onCall(name, args, out);
    return text(out);
  } catch (err) {
    onCall(name, args, { erro: err.message });
    return fail(err);
  }
};

function buildServer(api, version, onCall) {
  const server = new McpServer({ name: 'baixador-de-videos', version }, { instructions: INSTRUCTIONS });
  server.registerTool('listar_videos', {
    title: 'Listar vídeos de um link',
    description: 'Mostra quais vídeos existem num link (canal, aba, playlist, vídeo, post/reel ou coleção salva do Instagram) sem baixar nada. Diz também quais já foram baixados antes.',
    inputSchema: { link: z.string().describe('O link do YouTube ou do Instagram'), limite: z.number().int().min(1).max(500).optional().describe('Quantos vídeos mostrar (padrão 50)') },
  }, wrap('listar_videos', (a) => api.listVideos(a.link, a.limite || 50), onCall));
  server.registerTool('baixar', {
    title: 'Baixar vídeos',
    description: 'Baixa todos os vídeos dos links para a pasta do usuário (ou a pasta indicada). Volta na hora com o número do pedido; o download segue na janela do programa. Pula o que já foi baixado antes.',
    inputSchema: {
      links: z.array(z.string()).min(1).describe('Links do YouTube ou do Instagram'),
      formato: FORMAT,
      pasta: z.string().optional().describe('Pasta de destino no PC. Sem ela, usa a pasta escolhida na janela.'),
      subpastas: z.boolean().optional().describe('Uma subpasta para cada canal, playlist ou coleção (padrão: como na janela)'),
      baixar_de_novo: z.boolean().optional().describe('true para baixar mesmo o que já está no histórico (padrão false)'),
      limite_por_lista: z.number().int().min(1).optional().describe('Baixar só os N primeiros de cada lista'),
    },
  }, wrap('baixar', (a) => api.enqueue({ links: a.links, format: a.formato, folder: a.pasta, subfolders: a.subpastas, redownload: a.baixar_de_novo, limit: a.limite_por_lista, source: 'IA' }), onCall));
  server.registerTool('status', {
    title: 'Status dos downloads',
    description: 'O que está acontecendo agora: fase, vídeo atual e progresso, prontos, erros com motivo, fila de pedidos e resumo dos últimos pedidos terminados.',
    inputSchema: {},
  }, wrap('status', () => api.status(), onCall));
  server.registerTool('parar', {
    title: 'Parar o download',
    description: 'Para o download atual. Com limpar_fila=true também cancela os pedidos que estavam esperando.',
    inputSchema: { limpar_fila: z.boolean().optional() },
  }, wrap('parar', (a) => api.stop(!!a.limpar_fila), onCall));
  server.registerTool('instagram_colecoes', {
    title: 'Coleções salvas do Instagram',
    description: 'Lista as coleções de posts salvos do usuário no Instagram (inclui "Todos os salvos"), com quantidades. Precisa que o Instagram esteja conectado no programa.',
    inputSchema: {},
  }, wrap('instagram_colecoes', () => api.igCollections(), onCall));
  server.registerTool('instagram_baixar_colecao', {
    title: 'Baixar uma coleção salva do Instagram',
    description: 'Baixa os vídeos e reels de uma coleção salva (pelo nome ou id; "todos" para todos os salvos). Os vídeos são baixados sem a conta; o que já foi baixado é pulado.',
    inputSchema: { colecao: z.string().describe('Nome ou id da coleção, ou "todos"'), formato: FORMAT, pasta: z.string().optional() },
  }, wrap('instagram_baixar_colecao', async (a) => {
    const link = await api.igCollectionLink(a.colecao);
    return api.enqueue({ links: [link], format: a.formato, folder: a.pasta, source: 'IA' });
  }, onCall));
  server.registerTool('historico', {
    title: 'Histórico de downloads',
    description: 'O que já foi baixado (mais recentes primeiro), com título, link, arquivo e data. Pode filtrar por texto.',
    inputSchema: { busca: z.string().optional(), limite: z.number().int().min(1).max(1000).optional() },
  }, wrap('historico', (a) => api.history(a.busca || '', a.limite || 50), onCall));
  return server;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 4 * 1024 * 1024) {
        reject(new Error('too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** Starts the server. Resolves with { url, port, close } or rejects (e.g. port in use). */
function startMcpServer({ api, port = DEFAULT_PORT, version = '0.0.0', log = () => {}, onCall = () => {} }) {
  const okHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const srv = http.createServer(async (req, res) => {
    // Only this computer, and never a web page in a browser (DNS rebinding / cross-site).
    if (!okHosts.has(String(req.headers.host || '').toLowerCase()) || (req.headers.origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.origin))) {
      res.writeHead(403).end('forbidden');
      return;
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, app: 'baixador-de-videos', version }));
      return;
    }
    if (url.pathname !== '/mcp') {
      res.writeHead(404).end('not found');
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' }).end();
      return;
    }
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null }));
      return;
    }
    // Stateless: a fresh server and transport per request.
    const server = buildServer(api, version, onCall);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (err) {
      log('mcp: ' + err.message);
      if (!res.headersSent) res.writeHead(500).end();
    }
  });
  return new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(port, '127.0.0.1', () => {
      srv.removeListener('error', reject);
      log(`MCP em http://127.0.0.1:${port}/mcp`);
      resolve({ url: `http://127.0.0.1:${port}/mcp`, port, close: () => new Promise((r) => srv.close(() => r())) });
    });
  });
}

module.exports = { startMcpServer, DEFAULT_PORT, INSTRUCTIONS };
