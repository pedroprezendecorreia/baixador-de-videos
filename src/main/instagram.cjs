'use strict';
// Reads the lists of posts saved on the user's Instagram account. The account is used ONLY to
// read these lists; every video is then downloaded by its public link, without the account.
// Instagram has no official API for saved posts, so this uses the same internal web API the
// site itself calls. `getJson(url)` does a logged-in GET (an Electron session in the app, a
// fake in the tests).

const BASE = 'https://www.instagram.com';
const APP_ID = '936619743392459'; // the web app's public id, sent by instagram.com itself
const ALL = 'ALL_MEDIA_AUTO_COLLECTION';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function headers(csrf) {
  return {
    'X-IG-App-ID': APP_ID,
    'X-Requested-With': 'XMLHttpRequest',
    'X-CSRFToken': csrf || '',
    Accept: 'application/json',
    Referer: BASE + '/',
  };
}

/** A saved-collection link: instagram.com/<user>/saved/<name>/<id>/ or .../saved/all-posts/. */
function parseCollectionLink(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!/(^|\.)instagram\.com$/.test(u.hostname)) return null;
  const p = u.pathname.split('/').filter(Boolean);
  const i = p.indexOf('saved');
  if (i < 1) return null;
  if (p[i + 1] === 'all-posts' || p.length === i + 1) return { id: ALL, name: 'Todos os salvos', user: p[i - 1] };
  if (p[i + 2] && /^\d+$/.test(p[i + 2])) return { id: p[i + 2], name: decodeURIComponent(p[i + 1]), user: p[i - 1] };
  return null;
}

function collectionLink(username, c) {
  const user = username || 'eu';
  if (c.id === ALL) return `${BASE}/${user}/saved/all-posts/`;
  const slug = encodeURIComponent(String(c.name || 'colecao').toLowerCase().replace(/\s+/g, '-'));
  return `${BASE}/${user}/saved/${slug}/${c.id}/`;
}

function coverOf(c) {
  const m = c.cover_media || (c.cover_media_list && c.cover_media_list[0]);
  const cand = m && m.image_versions2 && m.image_versions2.candidates;
  return cand && cand.length ? cand[cand.length - 1].url : null;
}

function hasVideo(media) {
  if (!media) return false;
  if (media.media_type === 2) return true;
  if (media.media_type === 8 && Array.isArray(media.carousel_media)) return media.carousel_media.some((m) => m.media_type === 2);
  return Array.isArray(media.video_versions) && media.video_versions.length > 0;
}

const area = (x) => (x.width || 0) * (x.height || 0);
function bestOf(list) {
  if (!Array.isArray(list) || !list.length) return null;
  return list.reduce((a, b) => (area(b) > area(a) ? b : a));
}

/**
 * The files of a post, straight from Instagram's servers (no account needed to fetch them):
 * one per slide of a carousel, or the post's own video or photo.
 */
function postFiles(media) {
  const slides = media.media_type === 8 && Array.isArray(media.carousel_media) && media.carousel_media.length ? media.carousel_media : [media];
  const out = [];
  for (const m of slides) {
    const v = bestOf(m.video_versions);
    if (v && v.url) out.push({ kind: 'video', url: v.url, w: v.width || null, h: v.height || null, duration: typeof m.video_duration === 'number' ? m.video_duration : null });
    // A video page without its address: the post is fetched the usual way (yt-dlp) instead.
    else if (m.media_type === 2) return [];
    else {
      const img = bestOf(m.image_versions2 && m.image_versions2.candidates);
      if (img && img.url) out.push({ kind: 'image', url: img.url, w: img.width || null, h: img.height || null });
    }
  }
  return out;
}

/**
 * A saved post as a download item. A post with one video becomes a video file; a photo or a
 * carousel (several pages) becomes a folder of its own with every page.
 */
function postItem(media) {
  const code = media.code;
  const reel = media.product_type === 'clips';
  const caption = media.caption && media.caption.text ? media.caption.text.replace(/\s+/g, ' ').trim() : '';
  const owner = media.user && media.user.username ? '@' + media.user.username : '';
  const title = (caption ? caption.slice(0, 90) + (caption.length > 90 ? '…' : '') : reel ? 'Reel' : 'Post') + (owner ? ` · ${owner}` : '');
  const cand = media.image_versions2 && media.image_versions2.candidates;
  const video = hasVideo(media);
  const priv = !!(media.user && media.user.is_private);
  const files = postFiles(media);
  const gallery = media.media_type === 8 || !video;
  const item = {
    id: code,
    platform: 'instagram',
    title,
    url: `${BASE}/${reel ? 'reel' : 'p'}/${code}/`,
    duration: typeof media.video_duration === 'number' ? Math.round(media.video_duration) : null,
    thumb: cand && cand.length ? cand[cand.length - 1].url : null,
    status: 'pending',
    note: '',
    kind: gallery ? 'gallery' : 'video',
    files,
    caption,
    owner,
    // What the versions before 1.2 skipped (posts without video, private profiles).
    oldSkip: !video || priv,
  };
  if (!files.length) {
    // Without the files' addresses: videos go through yt-dlp, by the public link.
    item.kind = 'video';
    if (!video || priv) {
      item.status = 'skipped';
      item.note = !video ? 'Post sem vídeo' : 'Perfil privado: não dá para baixar sem a conta';
    }
  }
  return item;
}

/**
 * The collections shown on the "Salvos" page (instagram.com/<user>/saved/), from its links:
 * [{ href, text, cover }] as read from the page. "Todos os salvos" is added by collections().
 */
function collectionsFromLinks(links) {
  const out = [];
  const seen = new Set();
  for (const l of links || []) {
    const c = parseCollectionLink(new URL(l.href, BASE).href);
    if (!c || c.id === ALL || seen.has(c.id)) continue;
    seen.add(c.id);
    // The tile shows the collection's name; the link only has it in lower case with dashes.
    const text = String(l.text || '').split('\n').map((t) => t.trim()).filter(Boolean)[0];
    out.push({ id: c.id, name: text || c.name.replace(/-/g, ' '), count: null, cover: l.cover || null });
  }
  return out;
}

/** The ids of the collections a saved post is in (the saved feed tells it for each post). */
function savedIn(it) {
  const m = it.media || it;
  return (it.saved_collection_ids || m.saved_collection_ids || []).map(String);
}

/**
 * - getJson(url, headers): a logged-in GET → parsed data ({ status: 'fail', gone: true } when
 *   Instagram no longer has that address).
 * - getUsername(): the signed-in user's name, read from the site (optional).
 * - readSavedPage(username): the links of the "Salvos" page (optional): Instagram retired the
 *   address that listed the collections, so they are read from the page itself.
 */
// Runs in the Instagram tab: the signed-in user's name. First the profile form's data; then the
// home page, where the user's own id appears next to their name.
function findUsernameJs(id) {
  return `(async () => {
    const H = { 'X-IG-App-ID': '936619743392459', 'X-Requested-With': 'XMLHttpRequest' };
    const m = document.cookie.match(/(?:^|; )csrftoken=([^;]+)/);
    if (m) H['X-CSRFToken'] = decodeURIComponent(m[1]);
    try {
      const r = await fetch('/api/v1/accounts/edit/web_form_data/', { credentials: 'include', headers: H });
      if (r.ok) { const d = await r.json(); if (d && d.form_data && d.form_data.username) return d.form_data.username; }
    } catch (e) {}
    const id = ${JSON.stringify(String(id || ''))};
    if (!id) return null;
    const html = await (await fetch('/', { credentials: 'include' })).text();
    const re = /"username":"([A-Za-z0-9._]{1,30})"/g;
    let best = null;
    for (let i = html.indexOf('"' + id + '"'); i >= 0; i = html.indexOf('"' + id + '"', i + 1)) {
      const start = Math.max(0, i - 400);
      const win = html.slice(start, i + 400);
      let mm; re.lastIndex = 0;
      while ((mm = re.exec(win))) { const d = Math.abs(start + mm.index - i); if (!best || d < best.d) best = { d, u: mm[1] }; }
    }
    return best ? best.u : null;
  })()`;
}

// Runs in the "Salvos" page: waits for the collection tiles, scrolls until no new ones appear,
// and returns each tile's link, text and picture.
const SAVED_LINKS_JS = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const found = new Map();
  let same = 0;
  for (let i = 0; i < 120; i++) {
    const before = found.size;
    for (const a of document.querySelectorAll('a[href*="/saved/"]')) {
      const href = a.getAttribute('href');
      if (found.has(href)) continue;
      const img = a.querySelector('img');
      let cover = img ? img.currentSrc || img.src : null;
      if (!cover) for (const el of a.querySelectorAll('*')) {
        const m = String((el.style && el.style.backgroundImage) || '').match(/url\\("?(.*?)"?\\)/);
        if (m) { cover = m[1]; break; }
      }
      found.set(href, { href, text: a.innerText || a.getAttribute('aria-label') || '', cover });
    }
    window.scrollTo(0, document.body.scrollHeight);
    if (found.size > 0 && found.size === before) { if (++same >= 6) break; } else same = 0;
    await sleep(500);
  }
  return { url: location.href, title: document.title, links: [...found.values()] };
})()`;

function createInstagram({ getJson, getCsrf = async () => '', getUserId = async () => null, getUsername = null, readSavedPage = null, pause = [3000, 8000], log = () => {} }) {
  const wait = () => sleep(pause[0] + Math.random() * (pause[1] - pause[0]));

  async function get(path) {
    const data = await getJson(BASE + path, headers(await getCsrf()));
    if (data && data.status === 'fail') {
      const msg = data.message || 'falhou';
      if (data.gone) throw Object.assign(new Error('Instagram: endereço desativado'), { code: 'gone' });
      if (/login_required|checkpoint|challenge/i.test(msg) || data.require_login) throw Object.assign(new Error('O Instagram pediu para entrar de novo. Clique em Conectar Instagram.'), { code: 'login' });
      throw new Error('Instagram: ' + msg);
    }
    return data;
  }

  async function me() {
    const id = await getUserId();
    if (!id) return null;
    let username = null;
    if (getUsername) {
      try {
        username = await getUsername();
      } catch (err) {
        log('instagram usuário: ' + err.message);
        if (err.code === 'login') return null;
      }
    }
    if (username) return { id, username };
    try {
      const d = await get(`/api/v1/users/${id}/info/`);
      return { id, username: d && d.user ? d.user.username : null };
    } catch (err) {
      log('instagram me: ' + err.message);
      if (err.code === 'login') return null;
      return { id, username: null };
    }
  }

  /** The user's collections, "Todos os salvos" first. */
  async function collections() {
    let out;
    try {
      out = await collectionsFromApi();
    } catch (err) {
      if (err.code !== 'gone' || !readSavedPage) throw err;
      const user = (await me()) || {};
      if (!user.username) throw new Error('Não deu para saber o seu nome de usuário no Instagram para abrir a página de salvos.');
      out = collectionsFromLinks(await readSavedPage(user.username));
      log(`instagram: ${out.length} coleções lidas da página de salvos`);
    }
    out.sort((a, b) => (a.id === ALL ? -1 : b.id === ALL ? 1 : 0));
    if (!out.some((c) => c.id === ALL)) out.unshift({ id: ALL, name: 'Todos os salvos', count: null, cover: null });
    return out;
  }

  async function collectionsFromApi() {
    const out = [];
    let maxId = '';
    for (let page = 0; page < 20; page++) {
      const types = encodeURIComponent(JSON.stringify([ALL, 'MEDIA']));
      const d = await get(`/api/v1/collections/list/?collection_types=${types}&include_public_only=0&get_cover_media_lists=true${maxId ? '&max_id=' + encodeURIComponent(maxId) : ''}`);
      for (const c of d.items || []) {
        const all = c.collection_type === ALL || c.collection_id === ALL;
        out.push({ id: all ? ALL : String(c.collection_id), name: all ? 'Todos os salvos' : c.collection_name, count: typeof c.collection_media_count === 'number' ? c.collection_media_count : null, cover: coverOf(c) });
      }
      if (!d.more_available || !d.next_max_id) break;
      maxId = d.next_max_id;
      await wait();
    }
    return out;
  }

  /** Every post of a collection, page by page (onPage(countSoFar) after each page). */
  async function collectionPosts(id, opts = {}) {
    if (id === ALL) return feed('/api/v1/feed/saved/posts/', null, opts);
    try {
      return await feed(`/api/v1/feed/collection/${encodeURIComponent(id)}/posts/`, null, opts);
    } catch (err) {
      if (err.code !== 'gone') throw err;
      // Instagram retired the address of a collection's posts: go through every saved post and
      // keep the ones in this collection (each saved post says which collections it is in).
      log(`instagram: coleção ${id} lida pela lista de todos os salvos`);
      return feed('/api/v1/feed/saved/posts/', (it) => savedIn(it).includes(String(id)), opts);
    }
  }

  async function feed(path, keep, { onPage = () => {}, shouldStop = () => false } = {}) {
    const items = [];
    const seen = new Set();
    let maxId = '';
    for (let page = 0; page < 1000; page++) {
      if (shouldStop()) break;
      const d = await get(path + (maxId ? '?max_id=' + encodeURIComponent(maxId) : ''));
      for (const it of d.items || []) {
        const media = it.media || it;
        if (!media || !media.code || seen.has(media.code)) continue;
        if (keep && !keep(it)) continue;
        seen.add(media.code);
        items.push(postItem(media));
      }
      onPage(items.length);
      if (!d.more_available || !d.next_max_id) break;
      maxId = d.next_max_id;
      await wait();
    }
    return items;
  }

  /**
   * Turns a saved-collection link into a download group, or returns null for other links.
   * Used by the job while it lists the pasted links.
   */
  async function resolve(link, { onFound = () => {} } = {}) {
    const c = parseCollectionLink(link);
    if (!c) return null;
    let name = c.name;
    if (c.id !== ALL) {
      try {
        const found = (await collections()).find((x) => x.id === c.id);
        if (found) name = found.name;
      } catch (err) {
        if (err.code === 'login') throw err;
      }
    }
    let last = 0;
    const items = await collectionPosts(c.id, {
      onPage: (n) => {
        onFound(n - last);
        last = n;
      },
    });
    return { link, title: `Instagram - ${name}`, platform: 'instagram', single: false, items };
  }

  return { me, collections, collectionPosts, resolve };
}

module.exports = { createInstagram, findUsernameJs, SAVED_LINKS_JS, parseCollectionLink, collectionLink, collectionsFromLinks, postItem, postFiles, hasVideo, ALL };
