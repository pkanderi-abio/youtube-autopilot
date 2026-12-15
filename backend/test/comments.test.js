import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { toCommentRows } from '../src/lib/comments.js';

const thread = (id, text, replies = []) => ({
  id,
  snippet: {
    channelId: 'UCowner',
    totalReplyCount: replies.length,
    topLevelComment: {
      id,
      snippet: { textOriginal: text, textDisplay: text, publishedAt: '2026-11-27T10:00:00Z', likeCount: 3, authorDisplayName: 'Viewer', authorChannelId: { value: 'UCviewer' } }
    }
  },
  ...(replies.length ? { replies: { comments: replies.map((author) => ({ snippet: { authorChannelId: { value: author } } })) } } : {})
});

describe('toCommentRows', () => {
  it('keeps text/date/likes and drops commenter identity', () => {
    const [row] = toCommentRows([thread('c1', 'Is this real?')], 'UCowner');
    assert.deepEqual(row, { id: 'c1', text: 'Is this real?', publishedAt: '2026-11-27T10:00:00Z', likeCount: 3, replyCount: 0, ownerReplied: false });
    assert.equal(JSON.stringify(row).includes('Viewer'), false);
  });

  it('flags ownerReplied only for a reply from the channel itself', () => {
    const rows = toCommentRows([thread('a', 'x', ['UCviewer']), thread('b', 'y', ['UCviewer', 'UCowner'])], 'UCowner');
    assert.deepEqual(rows.map((r) => r.ownerReplied), [false, true]);
  });

  it('drops empty comments and tolerates missing input', () => {
    assert.deepEqual(toCommentRows([thread('e', '')], 'UCowner'), []);
    assert.deepEqual(toCommentRows(undefined, 'UCowner'), []);
  });
});
