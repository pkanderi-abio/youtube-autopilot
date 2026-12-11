import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { XaiError } from '../src/lib/xai.js';
import {
  attachMotionClips,
  fitClip,
  maxClips,
  selectClipIndexes,
  videoMode
} from '../src/lib/videoClips.js';

const saved = {
  mode: process.env.VIDEO_MODE,
  cap: process.env.GROK_VIDEO_MAX_CLIPS,
  concurrency: process.env.GROK_VIDEO_CONCURRENCY
};

describe('motion clips', () => {
  beforeEach(() => {
    delete process.env.VIDEO_MODE;
    delete process.env.GROK_VIDEO_MAX_CLIPS;
    process.env.GROK_VIDEO_CONCURRENCY = '1';
  });
  afterEach(() => {
    for (const [key, value] of Object.entries({
      VIDEO_MODE: saved.mode,
      GROK_VIDEO_MAX_CLIPS: saved.cap,
      GROK_VIDEO_CONCURRENCY: saved.concurrency
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('fits a clip to the voice by trimming, slowing, or looping', () => {
    assert.deepEqual(fitClip(12, 9), { stretch: 1, copies: 1 });
    const slowed = fitClip(8, 11);
    assert.ok(Math.abs(slowed.stretch - 1.375) < 1e-9);
    assert.equal(slowed.copies, 1);
    assert.deepEqual(fitClip(8, 20), { stretch: 1.6, copies: 2 });
  });

  it('caps clips but always keeps the opening shot', () => {
    assert.equal(videoMode(), 'clips');
    assert.equal(maxClips(), 40);
    assert.deepEqual(selectClipIndexes([0, 1, 2, 3, 4, 5, 6, 7], 40), [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(selectClipIndexes([0, 1, 2, 3, 4], 3), [0, 2, 4]);
    assert.deepEqual(selectClipIndexes([3, 1, 4, 2], 1), [3]);
    process.env.VIDEO_MODE = 'stills';
    assert.equal(videoMode(), 'stills');
  });

  it('skips the video API in stills mode', async () => {
    process.env.VIDEO_MODE = 'stills';
    let called = 0;
    const n = await attachMotionClips(
      { format: 'short' },
      { scenes: [{ image: 'a.jpg', speechDuration: 4, visual: 'a boat' }] },
      { scenes: [{ index: 0, pauseSeconds: 0.3 }] },
      { generate: async () => { called += 1; } }
    );
    assert.equal(n, 0);
    assert.equal(called, 0);
  });

  it('keeps a still when one clip is moderated and fails the run on 402', async () => {
    const script = {
      scenes: [
        { image: 'a.jpg', speechDuration: 4, visual: 'a boat' },
        { image: 'b.jpg', speechDuration: 5, visual: 'a bird' }
      ]
    };
    const plan = { scenes: [{ index: 0, pauseSeconds: 0.3 }, { index: 1, pauseSeconds: 0.3 }] };
    const made = await attachMotionClips({ format: 'short' }, script, plan, {
      read: async () => Buffer.from('img'),
      generate: async () => { throw new Error('content blocked by moderation'); },
      save: async () => { throw new Error('should not save'); }
    });
    assert.equal(made, 0);
    assert.equal(script.scenes[0].clip, undefined);

    await assert.rejects(
      () => attachMotionClips({ format: 'long' }, script, plan, {
        read: async () => Buffer.from('img'),
        generate: async () => { throw new XaiError('402 insufficient credits', { status: 402, credit: true }); }
      }),
      (error) => error instanceof XaiError && error.credit
    );
  });

  it('stores a clip when generation succeeds', async () => {
    const script = { scenes: [{ image: '/tmp/scene-000.jpg', speechDuration: 6.2, visual: 'a lighthouse' }] };
    const plan = { scenes: [{ index: 0, pauseSeconds: 0.3 }] };
    let request;
    const n = await attachMotionClips({ format: 'short' }, script, plan, {
      read: async () => Buffer.from('jpeg'),
      generate: async (opts) => {
        request = opts;
        return { buffer: Buffer.from('mp4'), duration: 6, requestedSeconds: 6 };
      },
      save: async (scene, result) => {
        scene.clip = { path: 'mem.mp4', duration: result.duration };
      }
    });
    assert.equal(n, 1);
    assert.equal(request.duration, 7);
    assert.equal(request.aspectRatio, '9:16');
    assert.equal(script.scenes[0].clip.duration, 6);
  });
});
