// Private metrics stay in memory. Only a pillar name goes into a generation prompt.
import { getYoutubeAnalytics } from './youtube.js';

export async function audienceRows(
  channel,
  now = new Date(),
  api = getYoutubeAnalytics(channel),
) {
  // Leave two full days for reporting lag. YouTube may still omit recent data.
  const day = (n) =>
    new Date(now.getTime() - n * 86400000).toISOString().slice(0, 10);
  const startDate = day(30),
    endDate = day(3);
  const { data } = await api.reports.query(
    {
      ids: 'channel==MINE',
      startDate,
      endDate,
      dimensions: 'video',
      sort: '-views',
      maxResults: 200,
      metrics:
        'views,estimatedMinutesWatched,averageViewPercentage,subscribersGained',
    },
    { timeout: 12000 },
  );
  const columns = data.columnHeaders.map((h) => h.name);
  const rows = new Map();
  for (const row of data.rows || []) {
    const v = Object.fromEntries(columns.map((name, i) => [name, row[i]]));
    if (
      v.video &&
      [
        'views',
        'estimatedMinutesWatched',
        'averageViewPercentage',
        'subscribersGained',
      ].every((k) => Number.isFinite(v[k]) && v[k] >= 0)
    )
      rows.set(v.video, v);
  }
  return { rows, startDate, endDate };
}

export function rankPillars(videos, format, report) {
  const groups = new Map(),
    seen = new Set();
  for (const item of videos) {
    if (item.format !== format || !item.pillar) continue;
    const id = item.url?.match(/(?:youtu\.be\/|[?&]v=)([\w-]+)/)?.[1];
    const row = report.rows.get(id);
    if (!row?.views || seen.has(id)) continue;
    seen.add(id);
    const g = groups.get(item.pillar) || {
      pillar: item.pillar,
      videos: 0,
      views: 0,
      minutes: 0,
      gained: 0,
      weighted: 0,
    };
    g.videos++;
    g.views += row.views;
    g.minutes += row.estimatedMinutesWatched;
    g.gained += row.subscribersGained;
    g.weighted += row.views * row.averageViewPercentage;
    groups.set(item.pillar, g);
  }
  return [...groups.values()]
    .map(({ weighted, ...g }) => ({
      ...g,
      meanPercent: +(weighted / g.views).toFixed(1),
      subsPer1000: +((g.gained * 1000) / g.views).toFixed(2),
      enough: g.videos >= 3 && g.views >= 300,
    }))
    .sort(
      (a, b) => b.subsPer1000 - a.subsPer1000 || b.meanPercent - a.meanPercent,
    );
}

export async function growthHint(channel, history) {
  if (
    !process.env[channel.refreshTokenEnv] ||
    process.env.MOCK_AI === '1' ||
    process.env.DISABLE_GROWTH === '1'
  )
    return '';
  try {
    const ranked = rankPillars(
      history.videos,
      channel.format,
      await audienceRows(channel),
    ).filter((x) => x.enough);
    if (
      ranked.length < 2 ||
      ranked[0].gained < 2 ||
      ranked[0].subsPer1000 === ranked[1].subsPer1000
    )
      return '';
    return `Among comparable recent ${channel.format} videos, ${ranked[0].pillar} led on subscribers gained per thousand views. Use as a tie-breaker only. Choose a fresh question and a distinct visual demonstration.`;
  } catch {
    console.warn(
      '[growth] no audience data available. Check Analytics API and yt-analytics.readonly consent. Continuing with public statistics.',
    );
    return '';
  }
}
