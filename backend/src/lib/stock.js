// Free footage and illustrations. Pexels first for video, Pixabay first for
// kid illustrations. Neither site requires attribution. Missing keys and
// failed requests return no hits so the caller can use another free source.

import { withRetry } from './retry.js';

const PEXELS = 'https://api.pexels.com';
const PIXABAY = 'https://pixabay.com/api';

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
  return (hits || []).find((hit) => hit?.url && !used.has(`${hit.provider}:${hit.id}`)) || null;
}

async function getJson(url, headers, fetchImpl) {
  return withRetry(async () => {
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) {
      const error = new Error(`HTTP ${res.status}`);
      error.retryable = res.status === 429 || res.status >= 500;
      throw error;
    }
    return res.json();
  }, { attempts: 3, label: 'stock search' });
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
