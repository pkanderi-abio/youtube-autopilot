// Best-effort read of data/analytics-<channelId>.json. The hint the model sees
// uses the last 60 days only, age-normalized to views at 7 days. Missing
// stats stay null and are left out of the medians.
import { readFile } from 'fs/promises';
import path from 'path';
import { median, viewsAt7Days, normalizePool } from './poolPolicy.js';

const DATA_DIR = path.resolve('data');
const WINDOW_DAYS = 60;

export async function loadAnalytics(channelId) {
  try {
    const raw = await readFile(path.join(DATA_DIR, `analytics-${channelId}.json`), 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function aged(video, now) {
  const views = viewsAt7Days(video, now);
  if (views == null) return null;
  return { ...video, views };
}

export function buildPerformanceHint({ videos = [], pool = [], now = new Date() } = {}) {
  const cutoff = now.getTime() - WINDOW_DAYS * 86400000;
  const recent = videos
    .filter((v) => Date.parse(v.publishedAt) >= cutoff)
    .map((v) => aged(v, now))
    .filter(Boolean);
  if (recent.length < 4) return '';

  const byPillar = new Map(pool.map((item) => [item.topic, item.pillar]));
  const pillarViews = new Map();
  const itemViews = new Map();
  const longTitles = [];
  const shortTitles = [];
  for (const video of recent) {
    const pillar = video.pillar || byPillar.get(video.sourcePoolItem) || 'unknown';
    const list = pillarViews.get(pillar) || [];
    list.push(video.views);
    pillarViews.set(pillar, list);
    if (video.sourcePoolItem) {
      const items = itemViews.get(video.sourcePoolItem) || [];
      items.push(video.views);
      itemViews.set(video.sourcePoolItem, items);
    }
    (String(video.title || '').length > 30 ? longTitles : shortTitles).push(video.views);
  }

  const pillarLine = [...pillarViews.entries()]
    .map(([pillar, views]) => `${pillar} median ${Math.round(median(views))} (${views.length})`)
    .join('; ');

  const ranked = [...itemViews.entries()]
    .filter(([, views]) => views.length >= 2)
    .map(([item, views]) => ({ item, median: median(views), uses: views.length }))
    .sort((a, b) => b.median - a.median);
  const top = ranked.slice(0, Math.min(5, Math.ceil(ranked.length / 2)));
  const bottom = ranked.slice(top.length).slice(-5).reverse();
  const fmt = (row) => `${row.item} (${Math.round(row.median)} views at 7d, ${row.uses} uses)`;

  const longMed = median(longTitles);
  const shortMed = median(shortTitles);
  return `
Performance from the last 60 days, using views at 7 days (not lifetime totals). Unknown stats are excluded.
Pillars: ${pillarLine || '(none)'}
Title length: over 30 characters median ${longMed == null ? 'n/a' : Math.round(longMed)} (${longTitles.length} videos); 30 or fewer median ${shortMed == null ? 'n/a' : Math.round(shortMed)} (${shortTitles.length}).
Top items with at least 2 uses: ${top.length ? top.map(fmt).join('; ') : '(not enough repeats)'}
Bottom items with at least 2 uses: ${bottom.length ? bottom.map(fmt).join('; ') : '(not enough repeats)'}
Stop doing: reusing the same hook; pinning a fact on the wrong place or country; repeating a pool item that is already in the bottom list.`;
}

export async function poolPerformanceHint(channelId, history, isTrending, { pool = [], format } = {}) {
  if (isTrending) return '';
  const analytics = await loadAnalytics(channelId);
  if (!analytics?.videos?.length) return '';
  return buildPerformanceHint({ videos: analytics.videos.filter(v => !format || v.format === format), pool, now: new Date() });
}

export { normalizePool };
