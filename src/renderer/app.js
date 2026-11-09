'use strict';
/* global baixador */
const $ = (id) => document.getElementById(id);
const api = window.baixador;

const ICONS = {
  done: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="#3FB97A" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="Concluído"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  busy: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="#7AA7FF" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="Baixando"><path d="M12 4v11"/><path d="M7 10l5 5 5-5"/><path d="M5 20h14"/></svg>',
  spin: '<svg class="ico spin" viewBox="0 0 24 24" fill="none" stroke="#7AA7FF" stroke-width="2.4" stroke-linecap="round" role="img" aria-label="Em andamento"><path d="M12 3a9 9 0 1 1-9 9"/></svg>',
  error: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="#F2675B" stroke-width="2.4" stroke-linecap="round" role="img" aria-label="Erro"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5"/><path d="M12 16.2v.3"/></svg>',
  wait: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="#6B7280" stroke-width="2" stroke-linecap="round" role="img" aria-label="Na fila"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  skip: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="#6B7280" stroke-width="2" stroke-linecap="round" role="img" aria-label="Pulado"><circle cx="12" cy="12" r="9"/><path d="M8 12h8"/></svg>',
  okBig: '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#3FB97A" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  warnBig: '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#F0A33C" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 3l9.5 17h-19z"/><path d="M12 10v4"/><path d="M12 17.2v.3"/></svg>',
  badBig: '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#F2675B" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5"/><path d="M12 16.2v.3"/></svg>',
  stopBig: '<svg width="28" height="28" viewBox="0 0 24 24" fill="#F0A33C" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
};

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const nf1 = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
function bytes(n) {
  if (n == null || !isFinite(n)) return '';
  if (n < 1000 * 1024) return Math.max(1, Math.round(n / 1024)) + ' KB';
  if (n < 1000 * 1024 ** 2) return nf1.format(n / 1024 ** 2) + ' MB';
  return nf1.format(n / 1024 ** 3) + ' GB';
}
function duration(sec) {
  if (sec == null || !isFinite(sec)) return '';
  sec = Math.round(sec);
  if (sec < 60) return `${sec} s`;
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

let settings = {};
let state = null;
let logOpen = false;
let lastListKey = '';
let lastBusyId = null;

// ---------------------------------------------------------------- form
async function refreshChips() {
  const text = $('links').value;
  const links = await api.splitLinks(text);
  const chips = links.map((l) => `<span class="chip">${esc(l.label)}</span>`);
  const junk = text.split(/\n/).map((s) => s.trim()).filter(Boolean).length > 0 && !links.length;
  $('chips').innerHTML = links.length ? `<span class="hint">Reconhecidos:</span>${chips.join('')}` : junk ? '<span class="chip bad">Nenhum link reconhecido</span>' : '';
  $('startBtn').disabled = !links.length || !settings.folder;
  return links;
}

function showFolder() {
  $('folder').textContent = settings.folder || 'Nenhuma pasta escolhida';
  $('folder').title = settings.folder || '';
}

let saveTimer = null;
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => api.setSettings(collect()), 400);
}

function collect() {
  return {
    links: $('links').value,
    folder: settings.folder,
    format: $('format').value,
    skipExisting: $('skipExisting').checked,
    subfolders: $('subfolders').checked,
  };
}

async function start() {
  const links = await refreshChips();
  if (!links.length) return toast('Cole pelo menos um link do YouTube ou do Instagram.');
  if (!settings.folder) return toast('Escolha a pasta onde salvar.');
  lastListKey = '';
  const r = await api.start({ ...collect(), limit: window.__test.limit || 0 });
  if (r && r.ok === false) toast(r.error);
}

function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 3500);
}

// ---------------------------------------------------------------- state → screens
function show(id) {
  for (const s of ['screenForm', 'screenList', 'screenDl', 'screenDone']) $(s).hidden = s !== id;
}

function render(s) {
  state = s;
  const p = s.phase;
  if (p === 'idle') {
    show('screenForm');
    $('topSub').textContent = 'YouTube e Instagram';
  } else if (p === 'preparing' || p === 'listing') {
    show('screenList');
    renderListing(s);
  } else if (p === 'downloading') {
    show('screenDl');
    renderDownload(s);
    renderQueue(s);
  } else {
    show('screenDone');
    renderDone(s);
  }
  if (p !== 'idle') $('topSub').textContent = 'Salvando em ' + s.folder;
  document.title = titleFor(s);
  if (logOpen) renderLog();
}

function titleFor(s) {
  const c = s.counts;
  if (s.phase === 'downloading' && c.total) {
    const fin = c.done + c.error + c.skipped + c.exists;
    return `${Math.floor(((fin + (s.current ? s.current.progress || 0 : 0)) / c.total) * 100)}% · Baixador de Vídeos`;
  }
  if (s.phase === 'done') return 'Pronto · Baixador de Vídeos';
  return 'Baixador de Vídeos';
}

function renderListing(s) {
  const rows = [];
  const t = s.tools || {};
  const toolsDone = s.phase === 'listing';
  if (s.phase === 'preparing') {
    $('listTitle').textContent = 'Preparando o baixador…';
    $('listSub').textContent = t.label || 'Conferindo as ferramentas de download';
  } else {
    const found = s.listing.reduce((n, r) => n + (r.found || 0), 0);
    $('listTitle').textContent = 'Procurando os vídeos…';
    $('listSub').textContent = `Lendo ${plural(s.listing.length, 'link', 'links')}. ${found ? plural(found, 'vídeo encontrado', 'vídeos encontrados') + ' até agora.' : 'Isso leva alguns segundos por canal.'}`;
  }
  const bar = $('listBar').firstElementChild;
  if (s.phase === 'preparing' && typeof t.progress === 'number' && t.progress < 1) {
    bar.classList.remove('indeterminate');
    bar.style.width = Math.round(t.progress * 100) + '%';
  } else {
    bar.classList.add('indeterminate');
    bar.style.width = '';
  }
  rows.push(row(toolsDone ? 'done' : 'spin', toolsDone ? 'Ferramentas de download prontas' : t.label || 'Preparando as ferramentas', toolsDone ? (t.version ? 'yt-dlp ' + t.version : '') : typeof t.progress === 'number' && t.progress < 1 ? Math.round(t.progress * 100) + '%' : ''));
  const links = s.listing.length ? s.listing : [];
  for (const r of links) {
    const icon = r.status === 'done' ? 'done' : r.status === 'busy' ? 'spin' : r.status === 'error' ? 'error' : 'wait';
    const info = r.status === 'error' ? r.error : r.status === 'done' ? plural(r.found, 'vídeo', 'vídeos') : r.status === 'busy' ? (r.found ? `${r.found} encontrados até agora` : 'lendo…') : 'aguardando';
    rows.push(row(icon, r.label, info, r.status === 'error'));
  }
  $('listRows').innerHTML = rows.join('');
}

function row(icon, label, info, bad) {
  return `<div class="lrow">${ICONS[icon]}<span class="label">${esc(label)}</span><span class="info${bad ? ' bad' : ''}">${esc(info)}</span></div>`;
}

const pages = (it) => (it.kind === 'gallery' && it.files && it.files.length ? it.files.length : 0);
function itemInfo(it) {
  const p = pages(it);
  const pp = p ? plural(p, 'página', 'páginas') : '';
  switch (it.status) {
    case 'done': return (it.size ? bytes(it.size) : 'pronto') + (p ? ' · ' + pp : '');
    case 'busy': return Math.floor((it.progress || 0) * 100) + '%';
    case 'pending': return p ? `na fila · ${pp}` : 'na fila';
    case 'error': return it.note || 'Falhou';
    case 'skipped': return it.note || 'Pulado';
    case 'exists': return it.note || 'Já baixado antes';
    default: return 'na fila';
  }
}
const ITEM_ICON = { done: 'done', busy: 'busy', error: 'error', skipped: 'skip', exists: 'done', pending: 'wait' };

function renderDownload(s) {
  const c = s.counts;
  const finished = c.done + c.error + c.skipped + c.exists;
  const cur = s.current;
  const frac = c.total ? (finished + (cur ? cur.progress || 0 : 0)) / c.total : 0;
  const pos = Math.min(c.total, finished + 1);
  $('dlTitle').textContent = s.message && s.waitUntil ? 'Pausa pedida pelo site' : c.pending ? `Baixando ${pos} de ${c.total}` : 'Terminando…';
  const bits = [plural(c.done, 'pronto', 'prontos')];
  if (c.exists) bits.push(`${c.exists} já baixados antes`);
  if (c.error) bits.push(plural(c.error, 'com erro', 'com erro'));
  if (cur && cur.speed) bits.push(bytes(cur.speed) + '/s');
  const eta = s.eta != null ? s.eta : cur && cur.eta != null && c.pending <= 1 ? cur.eta : null;
  if (eta != null && eta > 0) bits.push('cerca de ' + duration(eta) + ' restantes');
  const est = s.estimate;
  if (est && est.remaining > 0) bits.push(`~${bytes(est.remaining)} ainda a ocupar no disco` + (est.free != null ? ` (${bytes(est.free)} livres)` : ''));
  // A pause asked by the site (Instagram, or YouTube's robot check) is shown instead.
  $('dlSub').textContent = s.message ? s.message : bits.join(' · ');
  $('dlSub').classList.toggle('bad', !!(est && est.free != null && est.remaining > est.free));
  $('dlBar').style.width = (frac * 100).toFixed(1) + '%';
  $('dlPct').textContent = Math.floor(frac * 100) + '%';

  if (cur) {
    $('current').style.visibility = 'visible';
    $('curTitle').textContent = cur.title;
    const img = $('curThumb');
    if (cur.thumb && img.getAttribute('src') !== cur.thumb) img.setAttribute('src', cur.thumb);
    if (!cur.thumb) img.removeAttribute('src');
    $('curBar').style.width = ((cur.progress || 0) * 100).toFixed(1) + '%';
    let info;
    if (cur.step === 'merge') info = state.format === 'mp3' ? 'Convertendo para MP3…' : 'Juntando vídeo e áudio…';
    else {
      info = `${Math.floor((cur.progress || 0) * 100)}%`;
      if (cur.total) info += ` · ${bytes(cur.downloaded)} de ${bytes(cur.total)}`;
      if (cur.pages > 1) info += ` · página ${cur.page} de ${cur.pages}`;
      if (cur.parts > 1) info += cur.part >= 1 ? ' · baixando o áudio' : ' · baixando a imagem, depois o áudio';
      if (cur.active > 1) info += ` · ${cur.active} ao mesmo tempo`;
    }
    $('curInfo').textContent = info;
  } else {
    $('current').style.visibility = 'hidden';
  }

  // The list is rebuilt only when a status changes; progress of the busy row is patched.
  const key = s.groups.map((g) => g.items.map((i) => i.status[0]).join('')).join('|');
  if (key !== lastListKey) {
    lastListKey = key;
    $('items').innerHTML = s.groups
      .map((g, gi) => {
        const d = g.items.filter((i) => i.status === 'done' || i.status === 'exists').length;
        const head = s.groups.length > 1 || !g.single ? `<div class="ghead"><span class="t">${esc(g.title)}</span><span class="n">${d} de ${g.items.length}${s.estimate && s.groups.length === 1 ? ' · ~' + bytes(s.estimate.total) + ' no total' : ''}</span></div>` : '';
        return head + g.items.map((it, ii) => `<div class="irow ${it.status}" data-k="${gi}-${ii}">${ICONS[ITEM_ICON[it.status]]}<span class="t">${esc(it.title)}</span><span class="s">${esc(itemInfo(it))}</span></div>`).join('');
      })
      .join('');
  } else {
    s.groups.forEach((g, gi) => g.items.forEach((it, ii) => {
      if (it.status !== 'busy') return;
      const el = document.querySelector(`[data-k="${gi}-${ii}"] .s`);
      if (el) el.textContent = itemInfo(it);
    }));
  }
  const busyId = cur ? cur.id : null;
  if (busyId && busyId !== lastBusyId) {
    const el = document.querySelector('.irow.busy');
    if (el) el.scrollIntoView({ block: 'nearest' });
  }
  lastBusyId = busyId;
}

function renderDone(s) {
  const c = s.counts;
  const badge = $('sumBadge');
  $('openFolder').hidden = s.phase === 'error' && !c.done;
  if (s.phase === 'error') {
    badge.className = 'badge bad';
    badge.innerHTML = ICONS.badBig;
    $('sumTitle').textContent = 'Não deu para baixar';
    $('sumSub').textContent = s.message || 'Algo deu errado. Veja os detalhes técnicos.';
  } else if (s.phase === 'stopped') {
    badge.className = 'badge warn';
    badge.innerHTML = ICONS.stopBig;
    $('sumTitle').textContent = 'Download parado';
    const left = s.estimate && s.estimate.remaining ? ` (~${bytes(s.estimate.remaining)})` : '';
    $('sumSub').textContent = `${plural(c.done, 'item baixado', 'itens baixados')} · ${plural(c.pending, 'ficou', 'ficaram')} para depois${left}` + (s.message ? '. ' + s.message : '');
  } else {
    badge.className = c.error ? 'badge warn' : 'badge ok';
    badge.innerHTML = c.error ? ICONS.warnBig : ICONS.okBig;
    const n = c.done;
    $('sumTitle').textContent = n ? `Pronto! ${plural(n, 'item baixado', 'itens baixados')}` : c.exists ? 'Nada novo para baixar' : 'Nada baixado';
    const bits = [];
    if (s.bytes) bits.push(bytes(s.bytes));
    if (c.exists) bits.push(`${c.exists} já ${c.exists === 1 ? 'tinha' : 'tinham'} sido ${c.exists === 1 ? 'baixado' : 'baixados'} antes`);
    if (c.skipped) bits.push(`${c.skipped} ${c.skipped === 1 ? 'pulado' : 'pulados'} (já tinham passado, ao vivo ou privados)`);
    if (c.error) bits.push(`${c.error} não ${c.error === 1 ? 'pôde' : 'puderam'} ser ${c.error === 1 ? 'baixado' : 'baixados'}`);
    if (s.startedAt && s.finishedAt) bits.push('em ' + duration((s.finishedAt - s.startedAt) / 1000));
    $('sumSub').textContent = bits.join(' · ');
  }

  $('groups').innerHTML = s.groups
    .map((g, gi) => {
      const ok = g.items.filter((i) => i.status === 'done' || i.status === 'exists').length;
      return `<div class="gcard"><span class="t" title="${esc(g.title)}">${esc(g.title)}</span><span class="n">${ok} de ${g.items.length}</span><div class="row"><span class="hint">${esc(g.folder === s.folder ? 'na pasta escolhida' : 'pasta ' + g.folder.split(/[\\/]/).pop())}</span><button class="link" data-open="${gi}" type="button">Abrir</button></div></div>`;
    })
    .join('');
  const errs = [];
  for (const g of s.groups) for (const it of g.items) if (it.status === 'error') errs.push({ it, g });
  const listErrs = (s.listing || []).filter((r) => r.status === 'error');
  $('errors').hidden = !errs.length && !listErrs.length;
  if (errs.length || listErrs.length) {
    const head = errs.length ? `${plural(errs.length, 'vídeo não pôde ser baixado', 'vídeos não puderam ser baixados')}` : 'Alguns links não puderam ser lidos';
    $('errors').innerHTML = `<span class="h">${esc(head)}</span>` +
      listErrs.map((r) => `<div class="erow"><span class="t">${esc(r.label)}</span><span class="s">${esc(r.error)}</span></div>`).join('') +
      errs.map(({ it, g }) => `<div class="erow"><span class="t" title="${esc(it.error || '')}">${esc(it.title)} · ${esc(g.title)}</span><span class="s">${esc(it.note)}</span></div>`).join('');
  }
  $('retryBtn').hidden = !(c.error || (s.phase === 'stopped' && c.pending));
  $('retryBtn').textContent = s.phase === 'stopped' ? 'Continuar de onde parou' : 'Tentar de novo o que falhou';
  $('againBtn').textContent = s.phase === 'error' ? 'Voltar' : 'Baixar outros links';
  $('scratchBtn').hidden = !s.groups.length;
}

function renderLog() {
  const pre = $('log');
  const atEnd = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 20;
  pre.textContent = state ? state.log.slice(-300).join('\n') : '';
  if (atEnd) pre.scrollTop = pre.scrollHeight;
}
function toggleLog(open) {
  logOpen = open == null ? !logOpen : open;
  $('logPane').hidden = !logOpen;
  for (const b of [$('toggleLog'), $('toggleLog2')]) {
    b.textContent = logOpen ? 'Esconder detalhes técnicos' : 'Mostrar detalhes técnicos';
    b.setAttribute('aria-expanded', String(logOpen));
  }
  if (logOpen) renderLog();
}

// ---------------------------------------------------------------- accounts, AI, queue
let info = null;
function renderInfo(i) {
  info = i;
  const ig = i.accounts.instagram || {};
  const yt = i.accounts.youtube || {};
  setChip('acctIg', ig.connected, ig.connected ? `Instagram · ${ig.username ? '@' + ig.username : 'conectado'} · só para listar` : 'Conectar Instagram');
  setChip('acctYt', yt.connected, yt.connected ? 'YouTube · conectado' : 'YouTube · opcional');
  const m = i.mcp;
  setChip('acctAi', m.running, m.running ? 'Usar com IA · ligado' : m.enabled && m.error ? 'Usar com IA · erro' : 'Usar com IA · desligado', m.enabled && m.error);
  $('openCollections').hidden = false;
  if (!$('mMcp').hidden) renderMcp();
  if (state) renderQueue(state);
}
function setChip(id, on, label, bad) {
  const el = $(id);
  el.classList.toggle('on', !!on);
  el.classList.toggle('bad', !!bad);
  el.querySelector('.lbl').textContent = label;
}
const SRC = { IA: 'Pedido do Claude ou do Codex', janela: '' };
function renderQueue(s) {
  if (!info) return;
  const q = info.queue;
  const src = q.active && q.active.source !== 'janela' ? SRC[q.active.source] || 'Pedido da IA' : '';
  $('dlSrc').hidden = !src;
  $('dlSrc').textContent = src;
  const waiting = q.waiting.length;
  const el = s.phase === 'downloading' ? $('dlSub') : null;
  if (el && waiting) el.textContent += ` · ${plural(waiting, 'pedido', 'pedidos')} na fila`;
}

function openModal(id) {
  for (const m of document.querySelectorAll('.modal')) m.hidden = m.id !== id;
}
function closeModals() {
  for (const m of document.querySelectorAll('.modal')) m.hidden = true;
}

// Instagram collections
let collections = [];
const picked = new Set();
async function openCollections() {
  if (!info || !info.accounts.instagram.connected) {
    const st = await api.login('instagram');
    if (!st || !st.connected) return toast('Entre no Instagram para ver as suas coleções.');
  }
  picked.clear();
  collections = [];
  openModal('mCollections');
  $('mColSub').textContent = 'Carregando as suas coleções…';
  $('colGrid').innerHTML = `<div class="empty">${ICONS.spin}</div>`;
  updateAdd();
  const r = await api.igCollections();
  if (!r.ok) {
    $('mColSub').textContent = 'Não deu para ler as coleções';
    $('colGrid').innerHTML = `<div class="empty bad">${esc(r.error)}</div>`;
    return;
  }
  collections = r.items;
  $('mColSub').textContent = `Conectado como ${r.user ? '@' + r.user : 'você'} · marque o que quer baixar`;
  drawCollections();
}
function drawCollections() {
  const tick = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  $('colGrid').innerHTML = collections.length
    ? collections.map((c, i) => `<button class="coll${picked.has(i) ? ' on' : ''}" data-i="${i}" type="button" aria-pressed="${picked.has(i)}"><div class="cover">${c.cover ? `<img src="${esc(c.cover)}" alt="" referrerpolicy="no-referrer">` : ''}</div><span class="tick">${picked.has(i) ? tick : ''}</span><span class="n">${esc(c.name)}</span><span class="c">${c.count != null ? plural(c.count, 'item', 'itens') : ''}</span></button>`).join('')
    : '<div class="empty">Você ainda não tem posts salvos.</div>';
  updateAdd();
}
function updateAdd() {
  const n = picked.size;
  $('addCollections').disabled = !n;
  $('addCollections').textContent = n ? `Adicionar ${plural(n, 'coleção', 'coleções')}` : 'Adicionar';
}
function addCollections() {
  const links = [...picked].map((i) => collections[i].link);
  const cur = $('links').value.trim();
  const have = new Set(cur.split(/\s+/));
  const add = links.filter((l) => !have.has(l));
  $('links').value = (cur ? cur + '\n' : '') + add.join('\n');
  closeModals();
  refreshChips();
  saveSoon();
}

// History
let hisTimer = null;
async function drawHistory() {
  const r = await api.historyList($('hisSearch').value);
  $('hisSub').textContent = r.total ? `${plural(r.total, 'vídeo baixado', 'vídeos baixados')} até hoje` : 'Nada baixado ainda';
  const fmt = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  $('hisList').innerHTML = r.items.length
    ? r.items.map((e) => `<div class="hrow"><div class="t"><b title="${esc(e.title)}">${esc(e.title || e.url)}</b><span title="${esc(e.url)}">${esc(e.group ? e.group + ' · ' : '')}${esc(e.url)}</span></div><span class="d">${esc(fmt.format(new Date(e.at)))}</span>${e.file ? `<button class="link" data-show="${esc(e.file)}" type="button">Mostrar</button>` : ''}<button class="link" data-del="${esc(e.key)}" type="button" title="Tirar do histórico (será baixado de novo na próxima vez)">Tirar</button></div>`).join('')
    : `<div class="empty">${$('hisSearch').value ? 'Nada encontrado.' : 'O que você baixar aparece aqui.'}</div>`;
  $('hisClear').disabled = !r.total;
}
function openHistory() {
  $('hisSearch').value = '';
  openModal('mHistory');
  drawHistory();
  $('hisSearch').focus();
}

// AI (MCP)
let cfgTab = 'claudeCode';
const CFG_HINT = {
  claudeCode: 'Rode uma vez no terminal:',
  claudeDesktop: 'Em Configurações > Desenvolvedor > Editar configuração, junte isto ao claude_desktop_config.json:',
  codex: 'Junte isto ao arquivo ~/.codex/config.toml:',
};
function renderMcp() {
  const m = info.mcp;
  $('mcpOn').checked = m.enabled;
  $('mcpOnLbl').textContent = m.running ? 'Ligado' : m.enabled ? 'Ligado, mas com erro' : 'Desligado';
  $('mcpUrl').textContent = m.url;
  $('mcpNote').textContent = m.error ? m.error : m.running ? 'Só este computador acessa. Liga sozinho toda vez que o programa abre.' : 'Desligado: a IA não consegue usar o programa.';
  $('mcpNote').style.color = m.error ? 'var(--bad)' : '';
  for (const t of document.querySelectorAll('.tab')) t.classList.toggle('on', t.dataset.tab === cfgTab);
  $('cfgHint').textContent = CFG_HINT[cfgTab];
  $('cfgText').textContent = m.config[cfgTab];
  const tf = (t) => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  $('mcpCalls').innerHTML = m.calls.length
    ? m.calls.map((c) => `<div class="call"><span class="tm">${esc(tf(c.at))}</span><code>${esc(c.name)}</code><span class="d" title="${esc(c.detail)}">${esc(c.detail)}</span></div>`).join('')
    : '<span class="hint">Nenhum pedido ainda.</span>';
}
function openMcp() {
  openModal('mMcp');
  renderMcp();
}

async function accountClick(site) {
  const st = info && info.accounts[site];
  if (st && st.connected) await api.logout(site);
  else await api.login(site);
}

// ---------------------------------------------------------------- wiring
async function init() {
  settings = await api.getSettings();
  $('links').value = settings.links || '';
  $('format').value = settings.format || 'best';
  $('skipExisting').checked = settings.skipExisting !== false;
  $('subfolders').checked = settings.subfolders !== false;
  showFolder();
  refreshChips();

  $('links').addEventListener('input', () => {
    refreshChips();
    saveSoon();
  });
  for (const id of ['format', 'skipExisting', 'subfolders']) $(id).addEventListener('change', saveSoon);
  $('pickFolder').addEventListener('click', async () => {
    const f = await api.pickFolder(settings.folder);
    if (f) {
      settings.folder = f;
      showFolder();
      refreshChips();
      saveSoon();
    }
  });
  $('startBtn').addEventListener('click', start);
  $('links').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) start();
  });
  $('stopBtn').addEventListener('click', () => api.stop());
  $('cancelList').addEventListener('click', () => api.stop());
  $('openFolder').addEventListener('click', () => api.openFolder(state && state.folder));
  $('groups').addEventListener('click', (e) => {
    const b = e.target.closest('[data-open]');
    if (b && state) api.openFolder(state.groups[Number(b.dataset.open)].folder);
  });
  $('retryBtn').addEventListener('click', () => {
    lastListKey = '';
    api.retry();
  });
  $('scratchBtn').addEventListener('click', async () => {
    lastListKey = '';
    const r = await api.fromScratch();
    if (r && r.ok) toggleLog(false);
  });
  $('againBtn').addEventListener('click', async () => {
    toggleLog(false);
    render(await api.reset());
  });
  $('toggleLog').addEventListener('click', () => toggleLog());
  $('toggleLog2').addEventListener('click', () => toggleLog());
  $('closeLog').addEventListener('click', () => toggleLog(false));
  $('openLog').addEventListener('click', () => api.openLog());

  $('acctIg').addEventListener('click', () => accountClick('instagram'));
  $('acctYt').addEventListener('click', () => accountClick('youtube'));
  $('acctAi').addEventListener('click', openMcp);
  $('openCollections').addEventListener('click', openCollections);
  $('openHistory').addEventListener('click', openHistory);
  $('colGrid').addEventListener('click', (e) => {
    const b = e.target.closest('[data-i]');
    if (!b) return;
    const i = Number(b.dataset.i);
    if (picked.has(i)) picked.delete(i);
    else picked.add(i);
    drawCollections();
  });
  $('addCollections').addEventListener('click', addCollections);
  $('hisSearch').addEventListener('input', () => {
    clearTimeout(hisTimer);
    hisTimer = setTimeout(drawHistory, 200);
  });
  $('hisList').addEventListener('click', async (e) => {
    const d = e.target.closest('[data-del]');
    if (d) {
      await api.historyRemove(d.dataset.del);
      drawHistory();
    }
    const sh = e.target.closest('[data-show]');
    if (sh) api.showFile(sh.dataset.show);
  });
  $('hisClear').addEventListener('click', async () => {
    if (await api.historyClear()) drawHistory();
  });
  $('mcpOn').addEventListener('change', async () => {
    info.mcp = await api.setMcp($('mcpOn').checked);
    renderMcp();
  });
  for (const t of document.querySelectorAll('.tab')) t.addEventListener('click', () => {
    cfgTab = t.dataset.tab;
    renderMcp();
  });
  $('cfgCopy').addEventListener('click', async () => {
    await api.copy(info.mcp.config[cfgTab]);
    $('cfgCopy').textContent = 'Copiado!';
    setTimeout(() => ($('cfgCopy').textContent = 'Copiar'), 1500);
  });
  for (const m of document.querySelectorAll('.modal')) {
    m.addEventListener('click', (e) => {
      if (e.target === m || e.target.closest('[data-close]')) closeModals();
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModals();
  });

  api.onInfo(renderInfo);
  api.onState(render);
  renderInfo(await api.info());
  render(await api.getState());
}

// Hooks for the automated self test.
window.__test = {
  limit: 0,
  fill(o) {
    $('links').value = o.links;
    settings.folder = o.folder;
    $('format').value = o.format || 'best';
    showFolder();
    return refreshChips().then(() => true);
  },
  start: () => start(),
  closeModals: () => closeModals(),
  openCollections: () => openCollections(),
  openHistory: () => openHistory(),
  openMcp: () => openMcp(),
};

init();
