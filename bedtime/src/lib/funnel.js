// Shorts -> long-form funnel. Shorts earn a small slice of a pooled fund,
// so on a long-first channel each Short is a teaser for the newest
// documentary. Links in Shorts descriptions are not clickable (YouTube,
// Aug 2023), so the pull comes from the narration itself, plus the
// "related video" field the owner can set in YouTube Studio.

const TRAILER_WINDOW_DAYS = 10;

// The newest long video that has no teaser Short yet, within the window.
export function pickTrailerTarget(channel, history, now = new Date()) {
  if (channel.format !== 'short' || !channel.shortsTrailLong) return null;
  const videos = history?.videos || [];
  const cutoff = now.getTime() - TRAILER_WINDOW_DAYS * 86400000;
  const teased = new Set(videos.filter((v) => v.trailerFor).map((v) => v.trailerFor));
  const longs = videos
    .filter((v) => v.format === 'long' && v.url && Date.parse(v.publishedAt) >= cutoff && !teased.has(v.url))
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  return longs[0] || null;
}

export function trailerTopic(long) {
  return {
    topic: long.sourcePoolItem || long.title,
    angle: `teaser for the full documentary "${long.title}"`,
    sourcePoolItem: long.sourcePoolItem || null,
    pillar: long.pillar || '',
    part: 1,
    trend: null,
    trailerFor: { url: long.url, title: long.title }
  };
}
