import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { uploadToYoutube } from '../src/steps/8-upload.js';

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
});
