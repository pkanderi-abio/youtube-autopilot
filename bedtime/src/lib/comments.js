// Shapes YouTube commentThreads.list items into the rows stored in
// data/analytics-<id>.json. The repo is public, so commenter names and
// channel ids are deliberately dropped: the comment id is enough to reply.
export const MAX_COMMENTS_PER_VIDEO = 20;

export function toCommentRows(items, ownerChannelId) {
  return (items || []).map((thread) => {
    const top = thread.snippet?.topLevelComment || {};
    const s = top.snippet || {};
    const replies = thread.replies?.comments || [];
    return {
      id: top.id || thread.id,
      text: s.textOriginal ?? s.textDisplay ?? '',
      publishedAt: s.publishedAt || null,
      likeCount: Number(s.likeCount) || 0,
      replyCount: Number(thread.snippet?.totalReplyCount) || 0,
      ownerReplied: Boolean(ownerChannelId) && replies.some(
        (r) => r.snippet?.authorChannelId?.value === ownerChannelId
      )
    };
  }).filter((row) => row.id && row.text);
}
