// Topic-pool rules shared by step 1 and the tests. Pool items are objects
// { topic, pillar, hook, season? }. A string is still accepted.

export const REUSE_WINDOW_DAYS = 75;
export const REUSE_CAP = 2;
export const RETIRE_MIN_USES = 3;
export const RETIRE_MIN_AGE_DAYS = 7;
export const RETIRE_MEDIAN_VIEWS = 25;
export const UNKNOWN_ZERO_START = Date.parse('2026-09-04T00:00:00Z');
export const UNKNOWN_ZERO_END = Date.parse('2026-10-03T23:59:59Z');

export function normalizePoolItem(item) {
  if (typeof item === 'string') return { topic: item, pillar: '', hook: '', season: '', audio: '' };
  return {
    topic: String(item?.topic || '').trim(),
    pillar: String(item?.pillar || ''),
    hook: String(item?.hook || ''),
    season: String(item?.season || ''),
    audio: String(item?.audio || '').trim()
  };
}

export function normalizePool(channel) {
  return (channel?.topicPool || []).map(normalizePoolItem).filter((item) => item.topic);
}

export function inSeason(item, now = new Date()) {
  if (!item.season) return true;
  if (item.season === 'december') return now.getUTCMonth() === 11;
  return true;
}

export function usesInWindow(videos, topic, now = new Date()) {
  const cutoff = now.getTime() - REUSE_WINDOW_DAYS * 86400000;
  return (videos || []).filter((v) => v.sourcePoolItem === topic && Date.parse(v.publishedAt) >= cutoff).length;
}

export function partNumber(videos, topic) {
  if (!topic) return 1;
  return (videos || []).filter((v) => v.sourcePoolItem === topic).length + 1;
}

export function isUnknownZeroWindow(publishedAt) {
  const t = Date.parse(publishedAt);
  return Number.isFinite(t) && t >= UNKNOWN_ZERO_START && t <= UNKNOWN_ZERO_END;
}

// A zero inside 4 Sep–3 Oct 2026 was a missing stat written as 0.
export function normalizeStatCount(publishedAt, value, { present = true } = {}) {
  if (!present || value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  if (n === 0 && isUnknownZeroWindow(publishedAt)) return null;
  return n;
}

export function median(values) {
  const nums = values.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

// A daily pull can observe a video between its seventh and eighth birthdays in days.
// Late imports and historical null-to-zero conversions are not observations.
export function viewsAt7Days(video, now = new Date()) {
  const published = Date.parse(video?.publishedAt);
  if (!(now.getTime() - published >= 7 * 86400000)) return null;
  if ('viewsAt7dFetchedAt' in video) {
    const days = (Date.parse(video.viewsAt7dFetchedAt) - published) / 86400000;
    if (!(days >= 7 && days < 8)) return null;
  }
  return normalizeStatCount(video.publishedAt, video.viewsAt7d);
}

export function firstWeekSnapshot(previous, publishedAt, viewCount, fetchedAt) {
  const now = new Date(fetchedAt);
  const old = previous?.viewsAt7dFetchedAt ? viewsAt7Days(previous, now) : null;
  if (old != null) return { viewsAt7d: old, viewsAt7dFetchedAt: previous.viewsAt7dFetchedAt };
  const viewsAt7d = viewsAt7Days({ publishedAt, viewsAt7d: viewCount, viewsAt7dFetchedAt: fetchedAt }, now);
  return { viewsAt7d, viewsAt7dFetchedAt: viewsAt7d == null ? null : fetchedAt };
}

export function retirementList(analyticsVideos, now = new Date()) {
  const byItem = new Map();
  for (const video of analyticsVideos || []) {
    if (!video?.sourcePoolItem) continue;
    const views = viewsAt7Days(video, now);
    if (views == null) continue;
    const list = byItem.get(video.sourcePoolItem) || [];
    list.push(views);
    byItem.set(video.sourcePoolItem, list);
  }
  const retired = [];
  for (const [topic, views] of byItem) {
    if (views.length < RETIRE_MIN_USES) continue;
    const mid = median(views);
    if (mid != null && mid < RETIRE_MEDIAN_VIEWS) retired.push({ topic, median: mid, uses: views.length });
  }
  return retired.sort((a, b) => a.median - b.median);
}

export function eligiblePool(channel, history, { retired = [], now = new Date() } = {}) {
  const retiredTopics = new Set(retired.map((r) => r.topic));
  const videos = history?.videos || [];
  return normalizePool(channel).filter((item) => {
    if (!inSeason(item, now)) return false;
    if (retiredTopics.has(item.topic)) return false;
    if (usesInWindow(videos, item.topic, now) >= REUSE_CAP) return false;
    return true;
  });
}

// The pillar furthest under its target share, looking at recent publishes
// we can still map back to a pool item.
export function pickPillar(channel, history, pool) {
  const pillars = channel.pillars || [];
  if (!pillars.length) return null;
  const byTopic = new Map(pool.map((item) => [item.topic, item.pillar]));
  const recent = (history?.videos || []).slice(-20);
  const counts = {};
  let total = 0;
  for (const video of recent) {
    const pillar = video.pillar || byTopic.get(video.sourcePoolItem);
    if (!pillar) continue;
    counts[pillar] = (counts[pillar] || 0) + 1;
    total += 1;
  }
  let best = pillars[0];
  let bestGap = -Infinity;
  for (const pillar of pillars) {
    const actual = total ? (counts[pillar.id] || 0) / total : 0;
    const gap = pillar.share - actual;
    if (gap > bestGap) {
      bestGap = gap;
      best = pillar;
    }
  }
  return best;
}

export function chooseShortVariant(channel, history, env = process.env) {
  if (channel.format !== 'short') return { id: 'standard' };
  if (channel.contentStyle === 'bedtime') return { id: 'bedtime' };
  const baby = channel.contentStyle === 'babyLearning';
  if (env.SHORT_TARGET_SECONDS) {
    return {
      id: 'override',
      seconds: String(env.SHORT_TARGET_SECONDS),
      targetWords: baby ? '40-60' : '80-100',
      minWords: baby ? 35 : 70,
      scenes: '5-7'
    };
  }
  const n = (history?.videos || []).filter((v) => v.format === 'short').length;
  if (n % 2 === 0) return { id: 'standard' };
  return baby
    ? { id: 'brief', seconds: '25-35', targetWords: '40-60', minWords: 35, scenes: '5-7' }
    : { id: 'brief', seconds: '25-35', targetWords: '80-100', minWords: 70, scenes: '5-7' };
}


export function countTitleShare(titles) {
  const list = titles.filter(Boolean);
  if (!list.length) return 0;
  return list.filter((t) => /\bcount/i.test(t)).length / list.length;
}
