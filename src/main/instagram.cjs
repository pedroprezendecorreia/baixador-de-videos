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

/** A saved post as a download item: its public link, so it is downloaded without the account. */
function postItem(media) {
  const code = media.code;
  const reel = media.product_type === 'clips';
  const caption = media.caption && media.caption.text ? media.caption.text.replace(/\s+/g, ' ').trim() : '';
  const owner = media.user && media.user.username ? '@' + media.user.username : '';
  const title = (caption ? caption.slice(0, 90) + (caption.length > 90 ? '…' : '') : reel ? 'Reel' : 'Post') + (owner ? ` · ${owner}` : '');
  const cand = media.image_versions2 && media.image_versions2.candidates;
  const video = hasVideo(media);
  // Downloads go without the account, so a post from a private profile cannot be fetched.
  const priv = !!(media.user && media.user.is_private);
  return {
    id: code,
    platform: 'instagram',
    title,
    url: `${BASE}/${reel ? 'reel' : 'p'}/${code}/`,
    duration: typeof media.video_duration === 'number' ? Math.round(media.video_duration) : null,
    thumb: cand && cand.length ? cand[cand.length - 1].url : null,
    status: video && !priv ? 'pending' : 'skipped',
    note: !video ? 'Post sem vídeo' : priv ? 'Perfil privado: não dá para baixar sem a conta' : '',
  };
}

function createInstagram({ getJson, getCsrf = async () => '', getUserId = async () => null, pause = [3000, 8000], log = () => {} }) {
  const wait = () => sleep(pause[0] + Math.random() * (pause[1] - pause[0]));

  async function get(path) {
    const data = await getJson(BASE + path, headers(await getCsrf()));
    if (data && data.status === 'fail') {
      const msg = data.message || 'falhou';
      if (/login_required|checkpoint|challenge/i.test(msg) || data.require_login) throw Object.assign(new Error('O Instagram pediu para entrar de novo. Clique em Conectar Instagram.'), { code: 'login' });
      throw new Error('Instagram: ' + msg);
    }
    return data;
  }

  async function me() {
    const id = await getUserId();
    if (!id) return null;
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
    out.sort((a, b) => (a.id === ALL ? -1 : b.id === ALL ? 1 : 0));
    if (!out.some((c) => c.id === ALL)) out.unshift({ id: ALL, name: 'Todos os salvos', count: null, cover: null });
    return out;
  }

  /** Every post of a collection, page by page (onPage(countSoFar) after each page). */
  async function collectionPosts(id, { onPage = () => {}, shouldStop = () => false } = {}) {
    const path = id === ALL ? '/api/v1/feed/saved/posts/' : `/api/v1/feed/collection/${encodeURIComponent(id)}/posts/`;
    const items = [];
    const seen = new Set();
    let maxId = '';
    for (let page = 0; page < 500; page++) {
      if (shouldStop()) break;
      const d = await get(path + (maxId ? '?max_id=' + encodeURIComponent(maxId) : ''));
      for (const it of d.items || []) {
        const media = it.media || it;
        if (!media || !media.code || seen.has(media.code)) continue;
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

module.exports = { createInstagram, parseCollectionLink, collectionLink, postItem, hasVideo, ALL };
