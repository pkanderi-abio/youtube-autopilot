// Step 8 - upload the finished video (+ thumbnail) to YouTube via the
// Data API v3, using the channel's stored OAuth refresh token.
// Also handles two post-upload growth actions when configured:
//   1. Add the video to a channel-scoped playlist (session watch time
//      boost, the biggest YouTube algo signal - playlists chain viewers
//      into the next video which grows watch-hours)
//   2. Post a first comment from the channel owner with a CTA
//      (engagement signal - YouTube pinning is NOT available via the
//      Data API as of 2026, but a fresh video's first comment still
//      appears at the top of the section)
// Both are best-effort - if either fails, the video is already live so
// we warn and move on rather than dying and losing history tracking.
import { getYoutubeClient, getYoutubeAuth, grantedScopes, COMMENT_SCOPE } from '../lib/youtube.js';
import { youtubeUploadDescription } from '../lib/youtubeDescription.js';
import { createReadStream } from 'fs';
import { withRetry } from '../lib/retry.js';

function setThumbnailWithRetry(youtube, videoId, thumbnailPath) {
  return withRetry(() => youtube.thumbnails.set({
    videoId,
    media: { body: createReadStream(thumbnailPath) }
  }), { attempts: 3, label: 'thumbnail' });
}

// Add the fresh video to the channel's configured playlist. Playlist
// membership is what tells YouTube's algo "these videos should be
// recommended together as a session" - the single biggest lever we
// have for growing watch-hours per viewer. Playlist ID must exist
// (create it once in YouTube Studio and paste the PL... ID into
// channels.json). Costs 50 quota units.
async function addToPlaylist(youtube, videoId, playlistId) {
  await youtube.playlistItems.insert({
    part: ['snippet'],
    requestBody: {
      snippet: {
        playlistId,
        resourceId: { kind: 'youtube#video', videoId }
      }
    }
  });
}

// Posts a first top-level comment from the channel owner. Not pinned
// (the Data API doesn't expose comment pinning as of 2026 - feature
// request open, unshipped), but a fresh video's first comment is
// still visible near the top of the comment section. The comment
// text is a CTA-flavored line generated as part of step 2's script,
// falling back to a generic invite if the script didn't produce one.
// Costs 50 quota units.
async function postFirstComment(youtube, videoId, commentText) {
  const text = typeof commentText === 'string' ? commentText.trim() : '';
  if (!text) return 'skipped';
  try {
    await youtube.commentThreads.insert({
      part: ['snippet'],
      requestBody: {
        snippet: {
          videoId,
          topLevelComment: {
            snippet: {
              textOriginal: text
            }
          }
        }
      }
    });
    return 'posted';
  } catch (error) {
    // Comments are disabled on some channels (e.g. madeForKids / comment
    // moderation) - a 403 / insufficient-permission response is an expected
    // skip, not a failure worth warning about.
    const status = error?.response?.status ?? error?.code;
    const message = String(error?.message || error);
    if (status === 403 || /insufficient permission|comments disabled|forbidden/i.test(message)) {
      return 'skipped';
    }
    throw error;
  }
}

function defaultCta(channel) {
  if (channel.madeForKids) {
    // NB: comments are DISABLED on kids content. postFirstComment will
    // fail with a 403; we still try (some Studio settings vary) but the
    // outer try/catch swallows it.
    return `More sing-alongs for little ones coming up! 🎵`;
  }
  return 'Which detail in the explanation was the surprising part?';
}

export async function uploadToYoutube(channel, { videoPath, thumbnailPath, title, description, tags, hashtags = [], commentCta }, { youtube = getYoutubeClient(channel) } = {}) {
  // videos.insert rejects "<", ">", and a description past 5,000 bytes
  // once hashtags are included. Fit it here so a long credit list cannot
  // fail the upload after the video has already rendered.
  const finalDescription = youtubeUploadDescription(description, hashtags);

  const res = await withRetry(() => {
    // Each attempt needs its own stream: a retry after a partial send would
    // otherwise reuse a consumed stream and upload a truncated file.
    const body = createReadStream(videoPath);
    body.on('error', () => {});
    return youtube.videos.insert({
      part: ['snippet', 'status'],
      requestBody: {
        snippet: {
          title,
          description: finalDescription,
          tags,
          categoryId: channel.categoryId
        },
        status: {
          privacyStatus: 'public',
          selfDeclaredMadeForKids: Boolean(channel.madeForKids),
          // YouTube requires disclosing realistic AI-generated/altered media.
          // Every frame and the voice here are AI-generated, so always declare it.
          containsSyntheticMedia: true
        }
      },
      media: { body }
    });
  }, { attempts: 4, label: 'youtube upload' });

  const videoId = res.data.id;

  // Video is live. All remaining steps are best-effort - a failure
  // here would previously have orphaned an already-published video
  // from our history log (real prior incident), so every one is
  // warn-and-continue.
  if (thumbnailPath) {
    try {
      await setThumbnailWithRetry(youtube, videoId, thumbnailPath);
    } catch (error) {
      console.warn(`[upload] thumbnail set failed after retries for ${videoId}, keeping default thumbnail:`, error.message);
    }
  }

  if (channel.playlistId) {
    try {
      await addToPlaylist(youtube, videoId, channel.playlistId);
      console.log(`[upload] added ${videoId} to playlist ${channel.playlistId}`);
    } catch (error) {
      console.warn(`[upload] playlist add failed for ${videoId} (playlist ${channel.playlistId}):`, error.message);
    }
  }

  // First-comment: skip for madeForKids channels where comments are
  // API-blocked anyway (would just throw 403).
  if (!channel.madeForKids) {
    // Check the token's scopes first so a token minted without the
    // comment permission says so plainly instead of failing every run.
    const scopes = await grantedScopes(getYoutubeAuth(channel));
    if (scopes) console.log(`[upload] token scopes for ${channel.id}: ${scopes.map((s) => s.replace('https://www.googleapis.com/auth/', '')).join(', ') || '(none)'}`);
    if (scopes && !scopes.includes(COMMENT_SCOPE)) {
      console.warn(`[upload] first comment skipped (non-fatal) on ${videoId}: ${channel.refreshTokenEnv} lacks the youtube.force-ssl scope; re-run \`npm run get-token\`, keep every permission box ticked, and update that secret`);
    } else {
      try {
        const cta = typeof commentCta === 'string' && commentCta.trim() ? commentCta : defaultCta(channel);
        const result = await postFirstComment(youtube, videoId, cta);
        if (result === 'posted') console.log(`[upload] posted first comment on ${videoId}`);
        else console.log(`[upload] first comment skipped on ${videoId} (empty text or comments disabled)`);
      } catch (error) {
        console.warn(`[upload] first comment failed (non-fatal) on ${videoId}: ${error.message}`);
      }
    }
  }

  return { videoId, url: `https://youtu.be/${videoId}` };
}
