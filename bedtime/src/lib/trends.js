// Niche trends: the most-viewed YouTube Shorts from the last 14 days for
// the pillar's search phrase. The generic Google daily-trends list pulled
// the channel off its pillars, so a search failure returns no trends
// rather than an unrelated seed list.
import { getYoutubeClient } from './youtube.js';

export async function fetchPillarShorts(channel, pillar) {
  const query = pillar?.search || pillar?.label;
  if (!query || !channel?.refreshTokenEnv || !process.env[channel.refreshTokenEnv]) return [];
  try {
    const youtube = getYoutubeClient(channel);
    const publishedAfter = new Date(Date.now() - 14 * 86400000).toISOString();
    const res = await youtube.search.list({
      part: ['snippet'],
      q: query,
      type: ['video'],
      videoDuration: 'short',
      order: 'viewCount',
      publishedAfter,
      maxResults: 5,
      relevanceLanguage: 'en',
      safeSearch: channel.madeForKids ? 'strict' : 'moderate'
    });
    return (res.data.items || [])
      .map((item) => item.snippet?.title)
      .filter(Boolean)
      .slice(0, 5);
  } catch (error) {
    console.warn(`[trends] YouTube Shorts search failed (${error.message}) - continuing with the pool only`);
    return [];
  }
}
