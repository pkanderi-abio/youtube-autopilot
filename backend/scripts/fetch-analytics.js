// Pulls real view/like/comment counts for every published video via the
// YouTube Data API (videos.list, part=statistics), plus the latest comment
// text (commentThreads.list) on videos that have any, and writes
// data/analytics-<channelId>.json. This is the analytics-feedback-loop
// piece the pipeline otherwise lacked entirely (see frontend's old
// revenueNote: "this pipeline has no YouTube Analytics integration").
//
// Runs on its own daily schedule (.github/workflows/analytics.yml), not
// as part of run-pipeline.js - it's read-only, auxiliary, and shouldn't
// affect (or be affected by) the publish path's fail-loud behavior. Uses
// the SAME OAuth refresh tokens already used for uploads: get-refresh-
// token.js requests the full 'youtube' scope (not just '.upload'), which
// already covers reading statistics on the channel's own videos, so no
// new consent/credential is required.
import 'dotenv/config';
import { readFile, writeFile, mkdir } from 'fs/promises';
import { existsSync } from 'fs';
import path from 'path';
import { getYoutubeClient } from '../src/lib/youtube.js';
import { normalizeStatCount, firstWeekSnapshot } from '../src/lib/poolPolicy.js';
import { toCommentRows, MAX_COMMENTS_PER_VIDEO } from '../src/lib/comments.js';

// Comment text for review-reputation style reads. Only fetched for videos
// whose statistics report comments (made-for-kids videos have them
// disabled and commentThreads.list 403s). 1 quota unit per video. A failed
// fetch keeps the previous snapshot's comments rather than blanking them.
async function fetchComments(youtube, videoId) {
  const res = await youtube.commentThreads.list({
    part: ['snippet', 'replies'],
    videoId,
    order: 'time',
    textFormat: 'plainText',
    maxResults: MAX_COMMENTS_PER_VIDEO
  });
  const items = res.data.items || [];
  return toCommentRows(items, items[0]?.snippet?.channelId);
}

const DATA_DIR = path.resolve('data');
const BATCH_SIZE = 50; // videos.list max ids per call

function videoIdFromUrl(url) {
  const m = url.match(/(?:youtu\.be\/|[?&]v=)([\w-]{6,})/);
  return m ? m[1] : null;
}

async function fetchStatsForChannel(channel) {
  const historyPath = path.join(DATA_DIR, `history-${channel.id}.json`);
  if (!existsSync(historyPath)) {
    console.log(`[analytics] no history yet for ${channel.id}, skipping`);
    return null;
  }
  const history = JSON.parse(await readFile(historyPath, 'utf8'));
  if (!history.videos?.length) return null;

  const youtube = getYoutubeClient(channel);
  const idToVideo = new Map();
  for (const v of history.videos) {
    const id = videoIdFromUrl(v.url);
    if (id) idToVideo.set(id, v);
  }
  const ids = [...idToVideo.keys()];

  const statsById = new Map();
  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    const batch = ids.slice(i, i + BATCH_SIZE);
    const res = await youtube.videos.list({ part: ['statistics'], id: batch });
    for (const item of res.data.items || []) {
      statsById.set(item.id, item.statistics || {});
    }
  }

  let previous = [];
  const outPath = path.join(DATA_DIR, `analytics-${channel.id}.json`);
  if (existsSync(outPath)) {
    try { previous = JSON.parse(await readFile(outPath, 'utf8')).videos || []; } catch { previous = []; }
  }
  const previousByUrl = new Map(previous.map((row) => [row.url, row]));
  const fetchedAt = new Date().toISOString();

  const commentsById = new Map();
  for (const [id, stats] of statsById) {
    if (!(Number(stats.commentCount) > 0)) continue;
    try {
      commentsById.set(id, await fetchComments(youtube, id));
    } catch (error) {
      console.warn(`[analytics] comments failed for ${channel.id} ${id}: ${error.message}`);
    }
  }

  const videos = [...idToVideo.entries()].map(([id, v]) => {
    const stats = statsById.get(id);
    const present = Boolean(stats);
    const viewCount = normalizeStatCount(v.publishedAt, stats?.viewCount, { present });
    const likeCount = normalizeStatCount(v.publishedAt, stats?.likeCount, { present });
    const commentCount = normalizeStatCount(v.publishedAt, stats?.commentCount, { present });
    const prev = previousByUrl.get(v.url);
    const { viewsAt7d, viewsAt7dFetchedAt } = firstWeekSnapshot(prev, v.publishedAt, viewCount, fetchedAt);
    const comments = commentsById.get(id) ?? prev?.comments ?? null;
    return {
      url: v.url,
      title: v.title,
      format: v.format || null,
      publishedAt: v.publishedAt,
      sourcePoolItem: v.sourcePoolItem || null,
      pillar: v.pillar || null,
      viewCount, likeCount, commentCount,
      viewsAt7d, viewsAt7dFetchedAt,
      ...(comments?.length ? { comments } : {})
    };
  });

  // Private audience metrics are queried in memory during selection or via npm run growth.
  return { fetchedAt, videos };

}

async function main() {
  const channels = JSON.parse(await readFile(path.resolve('config/channels.json'), 'utf8')).channels;
  if (!existsSync(DATA_DIR)) await mkdir(DATA_DIR, { recursive: true });

  for (const channel of channels) {
    try {
      const result = await fetchStatsForChannel(channel);
      if (!result) continue;
      await writeFile(path.join(DATA_DIR, `analytics-${channel.id}.json`), JSON.stringify(result, null, 2));
      const totalViews = result.videos.reduce((sum, v) => sum + (v.viewCount || 0), 0);
      const totalLikes = result.videos.reduce((sum, v) => sum + (v.likeCount || 0), 0);
      const totalComments = result.videos.reduce((sum, v) => sum + (v.comments?.length || 0), 0);
      console.log(`[analytics] ${channel.id}: ${result.videos.length} videos, ${totalViews} views, ${totalLikes} likes, ${totalComments} comments stored`);
    } catch (err) {
      // Best-effort per channel - one channel's auth/quota problem
      // shouldn't block the other channel's stats from refreshing.
      console.warn(`[analytics] failed for ${channel.id}:`, err.message);
    }
  }
}

main();
