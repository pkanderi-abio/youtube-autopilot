import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { uploadToYoutube } from '../src/steps/8-upload.js';
import { descriptionBytes, YOUTUBE_DESCRIPTION_MAX_BYTES } from '../src/lib/youtubeDescription.js';

describe('uploadToYoutube', () => {
  it('opens a fresh read stream for each upload retry', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'upload-test-'));
    const videoPath = path.join(dir, 'video.mp4');
    await writeFile(videoPath, 'fake video bytes');
    const streams = [];
    let attempts = 0;
    const youtube = {
      videos: {
        insert: async (request) => {
          attempts += 1;
          streams.push(request.media.body);
          if (attempts === 1) {
            // A transient failure: the retry helper should try again.
            throw new Error('ECONNRESET socket hang up');
          }
          return { data: { id: 'vid123' } };
        }
      },
      thumbnails: { set: async () => ({}) },
      playlistItems: { insert: async () => ({}) },
      commentThreads: { insert: async () => ({}) }
    };
    const originalWarn = console.warn;
    console.warn = () => { };
    try {
      const result = await uploadToYoutube(
        { id: 'demo', refreshTokenEnv: 'NOPE', madeForKids: true, categoryId: '27' },
        { videoPath, title: 't', description: 'd', tags: [] },
        { youtube }
      );
      assert.equal(result.videoId, 'vid123');
    } finally {
      console.warn = originalWarn;
      await rm(dir, { recursive: true, force: true });
    }
    assert.equal(attempts, 2);
    assert.equal(streams.length, 2);
    assert.notEqual(streams[0], streams[1]);
    for (const stream of streams) stream.destroy();
  });

  it('sends a description YouTube will accept when sources repeat and the text has angle brackets', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'upload-test-'));
    const videoPath = path.join(dir, 'video.mp4');
    await writeFile(videoPath, 'fake video bytes');
    let sent = '';
    let stream;
    const youtube = {
      videos: {
        insert: async (request) => {
          sent = request.requestBody.snippet.description;
          stream = request.media.body;
          return { data: { id: 'vid999' } };
        }
      },
      thumbnails: { set: async () => ({}) },
      playlistItems: { insert: async () => ({}) },
      commentThreads: { insert: async () => ({}) }
    };
    const entry = 'commons image 104706600 (Archive)';
    const description = `Temperatures < 0 froze the harbour.\n\nVisual sources: ${Array.from({ length: 200 }, () => entry).join(', ')}`;
    assert.ok(description.length > YOUTUBE_DESCRIPTION_MAX_BYTES);
    try {
      await uploadToYoutube(
        { id: 'demo', refreshTokenEnv: 'NOPE', madeForKids: true, categoryId: '27' },
        { videoPath, title: 't', description, tags: [], hashtags: ['#ice<age>'] },
        { youtube }
      );
    } finally {
      stream?.destroy();
      await rm(dir, { recursive: true, force: true });
    }
    assert.ok(descriptionBytes(sent) <= YOUTUBE_DESCRIPTION_MAX_BYTES);
    assert.equal(/[<>]/.test(sent), false);
    assert.ok(sent.startsWith('Temperatures  0 froze the harbour.'));
    assert.equal(sent.split(entry).length - 1, 1);
    assert.ok(sent.endsWith('#iceage'));
  });
});
