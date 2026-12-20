// Free footage and illustrations. Facts try Pexels, Pixabay, Wikimedia
// Commons, Openverse, then NASA. Storytime stays on illustrations and skips
// NASA. CC BY and CC BY-SA need a description credit; NC and ND are dropped.
// Missing keys and failed requests return no hits so the next source is tried.

import { withRetry } from './retry.js';
import {
  actionBias,
  commonsCategoryFromEntity,
  keywordFallbackOk,
  keywordOverlap,
  kidsConcreteWords,
  normalizeKidsText,
  rejectionReason,
  shotSearchQueries,
  tokenHitRate,
  usableWikidataHit
} from './relevance.js';

const PEXELS = 'https://api.pexels.com';
const PIXABAY = 'https://pixabay.com/api';
const COMMONS = 'https://commons.wikimedia.org/w/api.php';
const WIKIDATA = 'https://www.wikidata.org/w/api.php';
const OPENVERSE = 'https://api.openverse.org/v1/images/';
const OPENVERSE_VIDEO = 'https://api.openverse.org/v1/videos/';
const NASA = 'https://images-api.nasa.gov/search';
export const STOCK_USER_AGENT = 'YouTubeAutopilot/1.0 (https://github.com/pkanderi-abio/youtube-autopilot)';

export function stockKeys() {
  return {
    pexels: process.env.PEXELS_API_KEY || '',
    pixabay: process.env.PIXABAY_API_KEY || ''
  };
}

export function cleanQuery(text, { kids = false } = {}) {
  const words = String(text || '')
    .replace(/[^a-zA-Z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 2)
    .slice(0, 6);
  if (!kids) return (words.join(' ') || 'nature').slice(0, 80);
  const concrete = kidsConcreteWords(normalizeKidsText(words.join(' ') || text)).slice(0, 4);
  const base = concrete.join(' ') || 'animal';
  return `${base} cartoon`.slice(0, 80);
}

export function bestSizedFile(files, vertical) {
  const ranked = (files || [])
    .filter((file) => file?.link || file?.url)
    .map((file) => {
      const width = Number(file.width) || 0;
      const height = Number(file.height) || 0;
      const portrait = height >= width && height > 0;
      const oriented = vertical ? portrait : width > height;
      const hd = /hd|uhd|4k/i.test(String(file.quality || '')) || width >= 1280 ? 1 : 0;
      return { file, score: (oriented ? 1e12 : 0) + hd * 1e9 + width * height };
    })
    .sort((a, b) => b.score - a.score);
  return ranked[0]?.file || null;
}

export function normalizePexelsVideos(payload, vertical) {
  return (payload?.videos || []).map((video) => {
    const file = bestSizedFile(video.video_files, vertical);
    if (!file) return null;
    return {
      provider: 'pexels',
      kind: 'video',
      id: video.id,
      url: file.link,
      pageUrl: video.url,
      user: video.user?.name || '',
      title: video.url || '',
      mime: 'video/mp4',
      width: file.width,
      height: file.height
    };
  }).filter(Boolean);
}

export function normalizePixabayVideos(payload, vertical) {
  return (payload?.hits || []).map((hit) => {
    const files = ['large', 'medium', 'small', 'tiny']
      .map((size) => hit.videos?.[size])
      .filter((file) => file?.url)
      .map((file) => ({ ...file, link: file.url, quality: file.width >= 1280 ? 'hd' : 'sd' }));
    const file = bestSizedFile(files, vertical);
    if (!file) return null;
    return {
      provider: 'pixabay',
      kind: 'video',
      id: hit.id,
      url: file.url || file.link,
      pageUrl: hit.pageURL,
      user: hit.user || '',
      title: hit.tags || '',
      mime: 'video/mp4',
      width: file.width,
      height: file.height
    };
  }).filter(Boolean);
}

export function normalizePixabayImages(payload) {
  return (payload?.hits || []).map((hit) => ({
    provider: 'pixabay',
    kind: 'image',
    id: hit.id,
    url: hit.largeImageURL || hit.webformatURL,
    pageUrl: hit.pageURL,
    user: hit.user || '',
    title: hit.tags || '',
    mime: 'image/jpeg',
    width: hit.imageWidth,
    height: hit.imageHeight
  })).filter((hit) => hit.url);
}

export function normalizePexelsPhotos(payload) {
  return (payload?.photos || []).map((photo) => ({
    provider: 'pexels',
    kind: 'image',
    id: photo.id,
    url: photo.src?.large2x || photo.src?.large || photo.src?.original,
    pageUrl: photo.url,
    user: photo.photographer || '',
    title: photo.alt || '',
    mime: 'image/jpeg',
    width: photo.width,
    height: photo.height
  })).filter((hit) => hit.url);
}

// Some Commons pages put a whole license note, email included, where the
// author's name goes. The credit only needs the name.
export function creditName(value) {
  const text = stripTags(value);
  if (text.length <= 80 && !text.includes('@')) return text;
  const account = text.match(/\bUser:\s*([\w.-]+)/i);
  if (account) return account[1];
  return text.replace(/\S*@\S*/g, '').replace(/\s+/g, ' ').trim().slice(0, 80).trim();
}

export function stripTags(value) {
  return String(value || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

export function licenseAllowed(name) {
  const text = String(name || '').toLowerCase();
  if (!text) return false;
  if (/non-?commercial|\bnc\b|no ?deriv|\bnd\b/.test(text)) return false;
  return /cc0|cc-?zero|public domain|\bpd\b|cc[- ]by-sa|cc[- ]by|by-sa|\bby\b/.test(text);
}

export function needsAttribution(license) {
  const text = String(license || '').toLowerCase();
  if (!text || /cc0|public domain|\bpd\b|pexels|pixabay/.test(text)) return false;
  if (/non-?commercial|\bnc\b|\bnd\b/.test(text)) return false;
  return /by-sa|\bby\b/.test(text);
}

export function attributionLine(source) {
  if (!needsAttribution(source?.license)) return '';
  const who = source.user || 'Unknown author';
  const where = source.pageUrl || source.url || '';
  return `${who}, ${source.license}${where ? `, ${where}` : ''}`;
}

export function normalizeCommons(payload) {
  const pages = Object.values(payload?.query?.pages || {});
  return pages.map((page) => {
    const info = page.imageinfo?.[0];
    if (!info?.url && !info?.thumburl) return null;
    const meta = info.extmetadata || {};
    const license = stripTags(meta.LicenseShortName?.value || meta.License?.value || '');
    if (!licenseAllowed(license)) return null;
    const mimeRaw = info.mime || '';
    // An audio file's thumbnail is a generic file icon, not a picture.
    if (mimeRaw.startsWith('audio/') || (mimeRaw === 'application/ogg' && !(info.width > 0))) return null;
    const kind = mimeRaw.startsWith('video/') ? 'video' : 'image';
    const categories = [
      ...(page.categories || []).map((cat) => String(cat.title || '').replace(/^Category:/, '')),
      stripTags(meta.Categories?.value || '')
    ].filter(Boolean).join('|');
    const thumb = info.thumburl || '';
    // SVG clip art is served as a rendered PNG thumb. The original mime and
    // pixel size would otherwise be rejected before the picture is usable.
    const renderedThumb = /\/thumb\//.test(thumb) && Number(info.thumbwidth) >= 800 && Number(info.thumbheight) >= 800 && /\.png(\?|$)/i.test(thumb);
    const svgThumb = /svg/.test(mimeRaw) && renderedThumb;
    const hit = {
      provider: 'commons',
      kind,
      id: page.pageid || page.title,
      title: page.title || '',
      url: kind === 'video' ? (info.url || thumb) : (svgThumb ? thumb : (thumb || info.url)),
      pageUrl: info.descriptionurl || '',
      user: creditName(meta.Artist?.value || ''),
      description: stripTags(meta.ImageDescription?.value || ''),
      caption: stripTags(meta.ObjectName?.value || ''),
      categories,
      license,
      mime: svgThumb ? 'image/png' : mimeRaw,
      width: svgThumb ? info.thumbwidth : (info.width || info.thumbwidth),
      height: svgThumb ? info.thumbheight : (info.height || info.thumbheight),
      origin: page.origin || ''
    };
    if (rejectionReason(hit, { mediaOnly: true })) return null;
    return hit;
  }).filter(Boolean);
}

export function normalizeOpenverse(payload) {
  return (payload?.results || []).map((item) => {
    const license = item.license === 'by-sa'
      ? `CC BY-SA ${item.license_version || ''}`.trim()
      : item.license === 'by'
        ? `CC BY ${item.license_version || ''}`.trim()
        : item.license === 'cc0' || item.license === 'pdm' ? 'CC0' : '';
    if (!license || !licenseAllowed(license)) return null;
    const tags = (item.tags || []).map((tag) => tag.name || tag).join('|');
    const hit = {
      provider: 'openverse',
      kind: 'image',
      id: item.id,
      title: item.title || '',
      url: item.url,
      pageUrl: item.foreign_landing_url || item.url,
      user: item.creator || '',
      description: item.attribution || '',
      categories: tags,
      license,
      mime: mimeFromName(item.filetype || item.url, 'image'),
      width: item.width,
      height: item.height
    };
    if (rejectionReason(hit, { mediaOnly: true })) return null;
    return hit;
  }).filter((hit) => hit?.url);
}

export function normalizeOpenverseVideos(payload) {
  return (payload?.results || []).map((item) => {
    const license = item.license === 'by-sa'
      ? `CC BY-SA ${item.license_version || ''}`.trim()
      : item.license === 'by'
        ? `CC BY ${item.license_version || ''}`.trim()
        : item.license === 'cc0' || item.license === 'pdm' ? 'CC0' : '';
    if (!license || !licenseAllowed(license)) return null;
    if (item.audio_set || item.has_audio) return null;
    const hit = {
      provider: 'openverse',
      kind: 'video',
      id: item.id,
      title: item.title || '',
      url: item.url,
      pageUrl: item.foreign_landing_url || item.url,
      user: item.creator || '',
      description: item.attribution || '',
      categories: (item.tags || []).map((tag) => tag.name || tag).join('|'),
      license,
      mime: mimeFromName(item.filetype || item.url, 'video'),
      width: item.width,
      height: item.height
    };
    if (rejectionReason(hit, { mediaOnly: true })) return null;
    return hit;
  }).filter((hit) => hit?.url);
}

function mimeFromName(name, kind) {
  const text = String(name || '').toLowerCase();
  if (text.includes('png')) return 'image/png';
  if (text.includes('webp')) return 'image/webp';
  if (text.includes('webm')) return 'video/webm';
  if (text.includes('ogv') || text.includes('ogg')) return 'video/ogg';
  if (text.includes('mp4')) return 'video/mp4';
  if (text.includes('jpg') || text.includes('jpeg')) return 'image/jpeg';
  return kind === 'video' ? 'video/mp4' : 'image/jpeg';
}

export function normalizeNasa(payload) {
  return (payload?.collection?.items || []).map((item) => {
    const link = (item.links || []).find((entry) => /jpe?g|png/i.test(entry.href || ''));
    if (!link) return null;
    return {
      provider: 'nasa',
      kind: 'image',
      id: item.data?.[0]?.nasa_id || link.href,
      url: link.href,
      pageUrl: link.href,
      user: item.data?.[0]?.photographer || 'NASA',
      license: 'Public domain',
      title: item.data?.[0]?.title || '',
      description: item.data?.[0]?.description || '',
      mime: 'image/jpeg',
      width: 0,
      height: 0
    };
  }).filter(Boolean);
}

// One state per fetch implementation, so one per run. Every shot of a scene
// asks the same queries, so answers are kept. A site that says 429 is left
// alone for a while: retrying each search against an hourly limit once spent
// eight minutes of a Short on refusals.
const SHORT_WAIT_S = 10;
const MAX_PAUSE_S = 900;
const clients = new WeakMap();

function clientState(fetchImpl) {
  if (!clients.has(fetchImpl)) clients.set(fetchImpl, { answers: new Map(), sites: new Map() });
  return clients.get(fetchImpl);
}

function pauseSite(site, host, retryAfter) {
  const seconds = Math.min(MAX_PAUSE_S, Math.max(retryAfter || 0, 60 * 2 ** site.strikes));
  site.strikes += 1;
  site.until = Date.now() + seconds * 1000;
  console.warn(`[stock] ${host} is refusing searches (HTTP 429) - using the other sources for ${Math.round(seconds)}s`);
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A paused site was already reported once; don't repeat it for every search.
function warnSearch(label, error) {
  if (!error.paused) console.warn(`[stock] ${label} failed (${error.message})`);
}

export async function getJson(url, headers, fetchImpl, { sleepFn = wait } = {}) {
  const { answers, sites } = clientState(fetchImpl);
  if (answers.has(url)) return answers.get(url);
  const { host } = new URL(url);
  if (!sites.has(host)) sites.set(host, { until: 0, strikes: 0 });
  const site = sites.get(host);
  if (Date.now() < site.until) throw Object.assign(new Error(`${host} paused`), { paused: true, retryable: false });
  const ask = () => withRetry(async () => {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': STOCK_USER_AGENT, Accept: 'application/json', ...headers },
      signal: AbortSignal.timeout(30_000)
    });
    if (!res.ok) {
      const error = new Error(`HTTP ${res.status}`);
      error.retryable = res.status >= 500;
      error.limited = res.status === 429;
      error.retryAfter = Number(res.headers?.get?.('retry-after')) || 0;
      throw error;
    }
    return res.json();
  }, { attempts: 4, label: 'stock search' });
  let payload;
  try {
    payload = await ask().catch(async (error) => {
      if (!error.limited || !(error.retryAfter > 0 && error.retryAfter <= SHORT_WAIT_S)) throw error;
      await sleepFn(error.retryAfter * 1000);
      return ask();
    });
  } catch (error) {
    if (!error.limited) throw error;
    pauseSite(site, host, error.retryAfter);
    throw Object.assign(error, { paused: true });
  }
  site.strikes = 0;
  answers.set(url, payload);
  return payload;
}

export async function searchVideos(query, { vertical = true, pexels: allowPexels = true, fetchImpl = fetch } = {}) {
  const { pexels, pixabay } = stockKeys();
  const hits = [];
  const orientation = vertical ? 'portrait' : 'landscape';
  if (pexels && allowPexels) {
    try {
      const url = `${PEXELS}/videos/search?query=${encodeURIComponent(query)}&orientation=${orientation}&per_page=8`;
      const payload = await getJson(url, { Authorization: pexels }, fetchImpl);
      hits.push(...normalizePexelsVideos(payload, vertical));
    } catch (error) {
      warnSearch(`pexels video search`, error);
    }
  }
  if (pixabay) {
    try {
      const url = `${PIXABAY}/videos/?key=${encodeURIComponent(pixabay)}&q=${encodeURIComponent(query)}&orientation=${vertical ? 'vertical' : 'horizontal'}&safesearch=true&per_page=8`;
      const payload = await getJson(url, {}, fetchImpl);
      hits.push(...normalizePixabayVideos(payload, vertical));
    } catch (error) {
      warnSearch(`pixabay video search`, error);
    }
  }
  return hits;
}

export async function searchIllustrations(query, {
  vertical = true,
  kids = false,
  pixabay: allowPixabay = true,
  pexels: allowPexels = true,
  fetchImpl = fetch
} = {}) {
  const { pexels, pixabay } = stockKeys();
  const hits = [];
  const orientation = vertical ? 'vertical' : 'horizontal';
  const imageTypes = kids ? ['illustration', 'photo'] : ['photo'];
  if (pixabay && allowPixabay) {
    for (const imageType of imageTypes) {
      try {
        const url = `${PIXABAY}/?key=${encodeURIComponent(pixabay)}&q=${encodeURIComponent(query)}&image_type=${imageType}&orientation=${orientation}&safesearch=true&per_page=8`;
        const payload = await getJson(url, {}, fetchImpl);
        hits.push(...normalizePixabayImages(payload));
      } catch (error) {
        warnSearch(`pixabay ${imageType} search`, error);
      }
    }
    if (kids && hits.length < 4) {
      try {
        const url = `${PIXABAY}/?key=${encodeURIComponent(pixabay)}&q=${encodeURIComponent(query)}&image_type=vector&orientation=${orientation}&safesearch=true&per_page=8`;
        const payload = await getJson(url, {}, fetchImpl);
        hits.push(...normalizePixabayImages(payload));
      } catch (error) {
        warnSearch(`pixabay vector search`, error);
      }
    }
  }
  if (pexels && allowPexels) {
    try {
      const url = `${PEXELS}/v1/search?query=${encodeURIComponent(query)}&orientation=${vertical ? 'portrait' : 'landscape'}&per_page=6`;
      const payload = await getJson(url, { Authorization: pexels }, fetchImpl);
      hits.push(...normalizePexelsPhotos(payload));
    } catch (error) {
      warnSearch(`pexels photo search`, error);
    }
  }
  return hits;
}

function commonsParams(extra) {
  return new URLSearchParams({
    action: 'query',
    format: 'json',
    prop: 'imageinfo|categories',
    iiprop: 'url|size|mime|extmetadata',
    iiurlwidth: '1280',
    cllimit: '20',
    clshow: '!hidden',
    origin: '*',
    ...extra
  });
}

function videoMimeCounts(hits) {
  const counts = { webm: 0, ogv: 0, mp4: 0, other: 0 };
  for (const hit of hits || []) {
    const mime = `${hit?.mime || ''} ${hit?.title || ''}`.toLowerCase();
    if (mime.includes('webm')) counts.webm += 1;
    else if (mime.includes('ogv') || mime.includes('ogg')) counts.ogv += 1;
    else if (mime.includes('mp4')) counts.mp4 += 1;
    else counts.other += 1;
  }
  return counts;
}

function logVideoCounts(query, label, hits) {
  const counts = videoMimeCounts(hits);
  console.log(`[stock] commons video "${query}" ${label}: ${hits.length} (webm:${counts.webm} ogv:${counts.ogv} mp4:${counts.mp4})`);
}

async function commonsFileSearch(gsrsearch, { video = false, fetchImpl }) {
  const params = commonsParams({
    generator: 'search',
    gsrsearch,
    gsrnamespace: '6',
    gsrlimit: '8'
  });
  const payload = await getJson(`${COMMONS}?${params}`, {}, fetchImpl);
  return normalizeCommons(payload).filter((hit) => (video ? hit.kind === 'video' : hit.kind === 'image'));
}

async function searchCommons(query, { video = false, fetchImpl }) {
  // A parenthesized group such as "(filetype:bitmap)" matches nothing on
  // Commons. filetype:webm also matches nothing; filetype:video returns webm, ogv, and mp4.
  if (!video) return commonsFileSearch(`${query} filetype:bitmap`, { video: false, fetchImpl });
  const hits = await commonsFileSearch(`${query} filetype:video`, { video: true, fetchImpl });
  logVideoCounts(query, 'filetype:video', hits);
  if (hits.length) return hits;
  const extra = [];
  for (const mime of ['video/webm', 'video/ogg']) {
    const more = await commonsFileSearch(`${query} filemime:${mime}`, { video: true, fetchImpl });
    logVideoCounts(query, `filemime:${mime}`, more);
    extra.push(...more);
    if (extra.length) break;
  }
  const seen = new Set();
  return extra.filter((hit) => {
    const key = `${hit.provider}:${hit.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function searchCommonsCategory(category, { video = false, fetchImpl = fetch } = {}) {
  const title = `Category:${String(category || '').replace(/ /g, '_').replace(/^Category:/, '')}`;
  if (!category) return [];
  const params = commonsParams({
    generator: 'categorymembers',
    gcmtitle: title,
    gcmtype: 'file',
    gcmlimit: '30',
    gcmnamespace: '6'
  });
  const payload = await getJson(`${COMMONS}?${params}`, {}, fetchImpl);
  const label = String(category || '').replace(/_/g, ' ').replace(/^Category:/, '');
  return normalizeCommons({
    query: {
      pages: Object.fromEntries(Object.entries(payload?.query?.pages || {}).map(([id, page]) => [id, { ...page, origin: 'category' }]))
    }
  }).map((hit) => ({
    ...hit,
    categories: [label, hit.categories].filter(Boolean).join('|')
  })).filter((hit) => (video ? hit.kind === 'video' : hit.kind === 'image'));
}

export async function commonsCategoryFor(entity, fetchImpl = fetch) {
  const name = String(entity || '').trim();
  if (!name) return '';
  try {
    const searchParams = new URLSearchParams({
      action: 'wbsearchentities',
      search: name,
      language: 'en',
      format: 'json',
      type: 'item',
      limit: '4'
    });
    const search = await getJson(`${WIKIDATA}?${searchParams}`, {}, fetchImpl);
    const id = (search?.search || []).find((item) => usableWikidataHit(name, item))?.id;
    if (!id) return '';
    const entityParams = new URLSearchParams({
      action: 'wbgetentities',
      ids: id,
      props: 'claims|sitelinks',
      format: 'json'
    });
    const payload = await getJson(`${WIKIDATA}?${entityParams}`, {}, fetchImpl);
    return commonsCategoryFromEntity(payload?.entities?.[id]);
  } catch (error) {
    warnSearch(`wikidata category lookup`, error);
    return '';
  }
}

async function searchOpenverse(query, fetchImpl, { category = '' } = {}) {
  const params = new URLSearchParams({ q: query, license_type: 'commercial,modification', page_size: '10' });
  if (category) params.set('category', category);
  return normalizeOpenverse(await getJson(`${OPENVERSE}?${params}`, {}, fetchImpl));
}

// Illustrations and clip art. filetype:drawing is SVG; the PNG thumb is what
// we keep. A parenthesized filetype filter matches nothing, so these stay bare.
async function searchCommonsClipArt(query, fetchImpl) {
  const words = String(query || '').replace(/\bcliparts?\b/gi, ' ').replace(/\s+/g, ' ').trim() || 'animal';
  const gather = async (gsrsearch) => {
    try {
      return await commonsFileSearch(gsrsearch, { video: false, fetchImpl });
    } catch (error) {
      warnSearch(`commons clip art`, error);
      return [];
    }
  };
  const bitmap = await gather(`${words} illustration filetype:bitmap`);
  const drawing = await gather(`${words} filetype:drawing`);
  const seen = new Set();
  return [...bitmap, ...drawing].filter((hit) => {
    const key = `${hit.provider}:${hit.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function searchOpenverseVideos(query, fetchImpl) {
  const params = new URLSearchParams({ q: query, license_type: 'commercial,modification', page_size: '8' });
  try {
    const payload = await getJson(`${OPENVERSE_VIDEO}?${params}`, {}, fetchImpl);
    return normalizeOpenverseVideos(payload);
  } catch (error) {
    if (/404/.test(error.message)) return [];
    throw error;
  }
}

async function searchNasa(query, fetchImpl) {
  const params = new URLSearchParams({ q: query, media_type: 'image' });
  return normalizeNasa(await getJson(`${NASA}?${params}`, {}, fetchImpl));
}

function addHits(pool, hits, query, { entity, sceneQuery, seen, kids = false }) {
  for (const hit of hits || []) {
    if (rejectionReason(hit, { query, kids, entity })) continue;
    const key = `${hit.provider}:${hit.id}`;
    if (seen.has(key)) continue;
    const tagged = { ...hit, query };
    const check = keywordOverlap(entity, tagged, { kids });
    const fallback = kids ? check : keywordFallbackOk(entity, tagged);
    const sceneScore = kids ? (check.ok ? 1 : 0) : tokenHitRate(sceneQuery || query, tagged);
    if (kids && !check.ok) continue;
    if (!kids && !fallback.ok && hit.origin !== 'category' && sceneScore < 0.34) continue;
    if (!fallback.ok && pool.filter((item) => item.needsJudge).length >= 4) continue;
    seen.add(key);
    pool.push({
      ...tagged,
      score: Math.max(fallback.score, check.score),
      reason: fallback.ok ? fallback.reason : check.reason,
      needsJudge: !fallback.ok,
      sceneScore
    });
  }
}

function rankPool(pool, limit, sceneQuery, kids = false) {
  const rank = (hit) => {
    const base = (Number(hit.sceneScore) || 0) + actionBias(sceneQuery || hit.query, hit);
    if (!kids) return base;
    const title = `${hit.title || ''} ${hit.categories || ''}`.toLowerCase();
    const video = hit.kind === 'video' ? 0.6 : 0;
    const illustration = /\billustration\b/.test(title) ? 0.35 : 0;
    const clip = /clip\s?art|clipart/.test(title) ? 0.2 : 0;
    const cartoon = /\bcartoon\b/.test(title) ? 0.2 : 0;
    const iconUser = /openclipart|clker-free-vector/.test(String(hit.user || '').toLowerCase()) ? -0.25 : 0;
    return base + video + illustration + clip + cartoon + iconUser;
  };
  const byRank = (a, b) => rank(b) - rank(a)
    || Number(b.kind === 'video') - Number(a.kind === 'video')
    || b.score - a.score
    || Number(b.origin === 'category') - Number(a.origin === 'category');
  const ranked = [...pool].sort(byRank);
  if (limit < 2) return ranked.slice(0, limit);
  // Videos win ties, so a full video list would otherwise hide every still.
  // Kids clips of "flower" can all fail the look check while a garden photo
  // still matches, and historic wrecks often exist only as photographs.
  const stills = ranked.filter((hit) => hit.kind !== 'video');
  const videos = ranked.filter((hit) => hit.kind === 'video');
  if (!stills.length || !videos.length) return ranked.slice(0, limit);
  const stillSlots = Math.min(stills.length, Math.max(1, Math.ceil(limit / 3)));
  const videoSlots = Math.min(videos.length, limit - stillSlots);
  const chosen = [...videos.slice(0, videoSlots), ...stills.slice(0, limit - videoSlots)];
  if (chosen.length < limit) {
    const used = new Set(chosen.map((hit) => `${hit.provider}:${hit.id}`));
    for (const hit of ranked) {
      if (chosen.length >= limit) break;
      const key = `${hit.provider}:${hit.id}`;
      if (used.has(key)) continue;
      chosen.push(hit);
      used.add(key);
    }
  }
  return chosen.sort(byRank).slice(0, limit);
}

// Video first, then stills. Text search and the Commons category are ranked
// together, so an alphabetical map does not crowd out a landing photo.
export async function searchForShot({
  queries = [],
  entity = '',
  category = '',
  kids = false,
  vertical = true,
  fetchImpl = fetch,
  used = new Set(),
  limit = 4,
  deep = false
} = {}) {
  const pool = [];
  const seen = new Set(used);
  const list = shotSearchQueries(queries, entity, { kids });
  const sceneQuery = queries[0] || entity;
  const context = { entity, sceneQuery, seen, kids };
  const filled = () => !deep && pool.filter((hit) => hit.sceneScore >= 0.75 && !hit.needsJudge).length >= Math.min(3, limit);
  const stillCount = () => pool.filter((hit) => hit.kind !== 'video').length;
  const enoughStills = () => !deep && pool.filter((hit) => hit.kind !== 'video' && !hit.needsJudge).length >= limit;
  const want = deep ? Math.max(limit, 8) : limit;
  // Each source stands alone: one that refuses must not skip the next.
  const addFrom = async (steps, query, label) => {
    for (const step of steps) {
      try {
        addHits(pool, await step(), query, context);
      } catch (error) {
        warnSearch(label, error);
      }
    }
  };
  let clipartTried = false;
  if (!kids && category) {
    try {
      addHits(pool, await searchCommonsCategory(category, { video: true, fetchImpl }), entity, context);
    } catch (error) {
      warnSearch(`category video search`, error);
    }
  }
  if (kids) {
    // Toddlers respond far better to real moving clips (rubber ducks, bubbles,
    // animals, boats) than static clipart alone. Use curated Pexels/Pixabay safe search.
    for (const [qi, query] of list.slice(0, 2).entries()) {
      if (filled() || pool.length >= want) break;
      await addFrom([
        () => searchVideos(query, { vertical, pexels: qi === 0 && pool.length < want, fetchImpl })
      ], query, 'video search');
    }
  } else {
    for (const [qi, query] of list.entries()) {
      if (filled() || pool.length >= want) break;
      await addFrom([
        ...(qi < 2 ? [() => searchCommons(query, { video: true, fetchImpl })] : []),
        ...(qi === 0 ? [() => (pool.length < want ? searchOpenverseVideos(query, fetchImpl) : [])] : []),
        () => searchVideos(query, { vertical, pexels: qi < 2 && pool.length < want, fetchImpl })
      ], query, 'video search');
    }
  }
  if (!kids && category && stillCount() < want) {
    try {
      addHits(pool, await searchCommonsCategory(category, { video: false, fetchImpl }), entity, context);
    } catch (error) {
      warnSearch(`category image search`, error);
    }
  }
  for (const [qi, query] of list.entries()) {
    if (kids ? (!deep && filled() && clipartTried) : (stillCount() >= want || (qi > 0 && enoughStills()))) break;
    try {
      if (kids) {
        if (/\bclipart\b/i.test(query)) clipartTried = true;
        const steps = [
          () => searchIllustrations(query, { vertical, kids: true, pexels: false, fetchImpl }),
          ...(/\bclipart\b/i.test(query) ? [() => (stillCount() < want ? searchCommonsClipArt(query, fetchImpl) : [])] : []),
          ...(qi < 2 || /\bclipart\b/i.test(query) ? [() => (stillCount() < want ? searchOpenverse(query, fetchImpl, { category: 'illustration' }) : [])] : []),
          ...(qi < 2 ? [() => (stillCount() < want ? searchIllustrations(query, { vertical, kids: true, pixabay: false, pexels: true, fetchImpl }) : [])] : [])
        ];
        await addFrom(steps, query, 'still search');
      } else {
        await addFrom([
          () => searchIllustrations(query, { vertical, kids: false, pexels: false, fetchImpl }),
          () => searchCommons(query, { video: false, fetchImpl }),
          ...(qi < 2 ? [() => (stillCount() < want ? searchNasa(query, fetchImpl) : [])] : []),
          ...(qi === 0 ? [() => (stillCount() < want ? searchOpenverse(query, fetchImpl) : [])] : []),
          ...(qi < 2 ? [() => (stillCount() < want ? searchIllustrations(query, { vertical, kids: false, pixabay: false, pexels: true, fetchImpl }) : [])] : [])
        ], query, 'still search');
      }
    } catch (error) {
      warnSearch(`still search`, error);
    }
  }
  const ranked = rankPool(pool, want, sceneQuery, kids);
  const videos = ranked.filter((hit) => hit.kind === 'video').length;
  console.log(`[stock] kept ${ranked.length} candidates (${videos} video, ${ranked.length - videos} stills) for "${sceneQuery}"`);
  return ranked;
}
