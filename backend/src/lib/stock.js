// Free footage and illustrations. Facts try Pexels, Pixabay, Wikimedia
// Commons, Openverse, then NASA. Storytime stays on illustrations and skips
// NASA. CC BY and CC BY-SA need a description credit; NC and ND are dropped.
// Missing keys and failed requests return no hits so the next source is tried.

import { withRetry } from './retry.js';

const PEXELS = 'https://api.pexels.com';
const PIXABAY = 'https://pixabay.com/api';
const COMMONS = 'https://commons.wikimedia.org/w/api.php';
const OPENVERSE = 'https://api.openverse.org/v1/images/';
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
  const base = words.join(' ') || (kids ? 'cartoon animal' : 'nature');
  return (kids ? `${base} cartoon` : base).slice(0, 80);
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
    width: photo.width,
    height: photo.height
  })).filter((hit) => hit.url);
}

export function takeUnused(hits, used) {
  return (hits || []).find((hit) => hit?.url && !used.has(`${hit.provider}:${hit.id}`) && bigEnough(hit.width, hit.height)) || null;
}

export function bigEnough(width, height) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (!w || !h) return true;
  return Math.max(w, h) >= 1080 || (w >= 800 && h >= 800);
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

export function broadenQuery(query) {
  const words = String(query || '').split(/\s+/).filter(Boolean);
  const out = [];
  if (words.length) out.push(words.join(' '));
  if (words.length > 2) out.push(words.slice(0, 2).join(' '));
  if (words.length > 1) out.push(words[0]);
  return [...new Set(out)];
}

export function normalizeCommons(payload) {
  const pages = Object.values(payload?.query?.pages || {});
  return pages.map((page) => {
    const info = page.imageinfo?.[0];
    if (!info?.url && !info?.thumburl) return null;
    const meta = info.extmetadata || {};
    const license = stripTags(meta.LicenseShortName?.value || meta.License?.value || '');
    if (!licenseAllowed(license)) return null;
    const mime = info.mime || '';
    const kind = mime.startsWith('video/') ? 'video' : 'image';
    return {
      provider: 'commons',
      kind,
      id: page.pageid || page.title,
      url: info.thumburl || info.url,
      pageUrl: info.descriptionurl || '',
      user: stripTags(meta.Artist?.value || ''),
      license,
      width: info.thumbwidth || info.width,
      height: info.thumbheight || info.height
    };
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
    return {
      provider: 'openverse',
      kind: 'image',
      id: item.id,
      url: item.url,
      pageUrl: item.foreign_landing_url || item.url,
      user: item.creator || '',
      license,
      width: item.width,
      height: item.height
    };
  }).filter((hit) => hit?.url);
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
      width: 0,
      height: 0
    };
  }).filter(Boolean);
}

async function getJson(url, headers, fetchImpl) {
  return withRetry(async () => {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': STOCK_USER_AGENT, Accept: 'application/json', ...headers },
      signal: AbortSignal.timeout(30_000)
    });
    if (res.status === 429) {
      const error = new Error('HTTP 429');
      error.retryable = true;
      throw error;
    }
    if (!res.ok) {
      const error = new Error(`HTTP ${res.status}`);
      error.retryable = res.status >= 500;
      throw error;
    }
    return res.json();
  }, { attempts: 4, label: 'stock search' });
}

export async function searchVideos(query, { vertical = true, fetchImpl = fetch } = {}) {
  const { pexels, pixabay } = stockKeys();
  const hits = [];
  const orientation = vertical ? 'portrait' : 'landscape';
  if (pexels) {
    try {
      const url = `${PEXELS}/videos/search?query=${encodeURIComponent(query)}&orientation=${orientation}&per_page=8`;
      const payload = await getJson(url, { Authorization: pexels }, fetchImpl);
      hits.push(...normalizePexelsVideos(payload, vertical));
    } catch (error) {
      console.warn(`[stock] pexels video search failed (${error.message})`);
    }
  }
  if (pixabay) {
    try {
      const url = `${PIXABAY}/videos/?key=${encodeURIComponent(pixabay)}&q=${encodeURIComponent(query)}&orientation=${vertical ? 'vertical' : 'horizontal'}&safesearch=true&per_page=8`;
      const payload = await getJson(url, {}, fetchImpl);
      hits.push(...normalizePixabayVideos(payload, vertical));
    } catch (error) {
      console.warn(`[stock] pixabay video search failed (${error.message})`);
    }
  }
  return hits;
}

export async function searchIllustrations(query, { vertical = true, kids = false, fetchImpl = fetch } = {}) {
  const { pexels, pixabay } = stockKeys();
  const hits = [];
  const orientation = vertical ? 'vertical' : 'horizontal';
  const imageTypes = kids ? ['vector', 'illustration'] : ['illustration', 'vector'];
  if (pixabay) {
    for (const imageType of imageTypes) {
      try {
        const url = `${PIXABAY}/?key=${encodeURIComponent(pixabay)}&q=${encodeURIComponent(query)}&image_type=${imageType}&orientation=${orientation}&safesearch=true&per_page=8`;
        const payload = await getJson(url, {}, fetchImpl);
        hits.push(...normalizePixabayImages(payload));
      } catch (error) {
        console.warn(`[stock] pixabay ${imageType} search failed (${error.message})`);
      }
    }
  }
  if (pexels) {
    try {
      const url = `${PEXELS}/v1/search?query=${encodeURIComponent(query)}&orientation=${vertical ? 'portrait' : 'landscape'}&per_page=6`;
      const payload = await getJson(url, { Authorization: pexels }, fetchImpl);
      hits.push(...normalizePexelsPhotos(payload));
    } catch (error) {
      console.warn(`[stock] pexels photo search failed (${error.message})`);
    }
  }
  return hits;
}

async function searchCommons(query, { video = false, fetchImpl }) {
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    generator: 'search',
    gsrsearch: video ? `filetype:video ${query}` : query,
    gsrnamespace: '6',
    gsrlimit: '8',
    prop: 'imageinfo',
    iiprop: 'url|size|mime|extmetadata',
    iiurlwidth: '1280',
    origin: '*'
  });
  const payload = await getJson(`${COMMONS}?${params}`, {}, fetchImpl);
  return normalizeCommons(payload).filter((hit) => (video ? hit.kind === 'video' : hit.kind === 'image'));
}

async function searchOpenverse(query, fetchImpl) {
  const params = new URLSearchParams({ q: query, license_type: 'commercial,modification', page_size: '10' });
  return normalizeOpenverse(await getJson(`${OPENVERSE}?${params}`, {}, fetchImpl));
}

async function searchNasa(query, fetchImpl) {
  const params = new URLSearchParams({ q: query, media_type: 'image' });
  return normalizeNasa(await getJson(`${NASA}?${params}`, {}, fetchImpl));
}

// Facts: keyed video, then keyless video, then stills. Kids stay on illustrations.
export async function searchFree(query, { vertical = true, kids = false, fetchImpl = fetch } = {}) {
  const steps = kids
    ? [
      () => searchIllustrations(query, { vertical, kids: true, fetchImpl }),
      () => searchOpenverse(`${query} illustration`, fetchImpl),
      () => searchCommons(`${query} drawing`, { video: false, fetchImpl })
    ]
    : [
      () => searchVideos(query, { vertical, fetchImpl }),
      () => searchCommons(query, { video: true, fetchImpl }),
      () => searchIllustrations(query, { vertical, kids: false, fetchImpl }),
      () => searchCommons(query, { video: false, fetchImpl }),
      () => searchOpenverse(query, fetchImpl),
      () => searchNasa(query, fetchImpl)
    ];
  const hits = [];
  for (const step of steps) {
    try {
      hits.push(...await step());
    } catch (error) {
      console.warn(`[stock] source failed (${error.message})`);
    }
  }
  return hits;
}
