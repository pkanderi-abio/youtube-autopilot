import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  bestSizedFile,
  cleanQuery,
  normalizePexelsPhotos,
  normalizePexelsVideos,
  normalizePixabayImages,
  searchIllustrations,
  searchVideos,
  takeUnused
} from '../src/lib/stock.js';
import { planShots } from '../src/lib/freeVisuals.js';
import { isTransientError, withRetry } from '../src/lib/retry.js';
import { resolveVideoMode } from '../src/lib/poolPolicy.js';
import { videoMode } from '../src/lib/videoClips.js';

describe('free stock', () => {
  const saved = {
    pexels: process.env.PEXELS_API_KEY,
    pixabay: process.env.PIXABAY_API_KEY,
    mode: process.env.VIDEO_MODE
  };
  beforeEach(() => {
    delete process.env.PEXELS_API_KEY;
    delete process.env.PIXABAY_API_KEY;
    delete process.env.VIDEO_MODE;
  });
  afterEach(() => {
    for (const [key, value] of Object.entries({
      PEXELS_API_KEY: saved.pexels,
      PIXABAY_API_KEY: saved.pixabay,
      VIDEO_MODE: saved.mode
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('prefers a portrait HD file for shorts and skips ids already used', () => {
    const file = bestSizedFile([
      { link: 'wide.mp4', width: 1920, height: 1080, quality: 'hd' },
      { link: 'tall.mp4', width: 1080, height: 1920, quality: 'hd' },
      { link: 'tiny.mp4', width: 360, height: 640, quality: 'sd' }
    ], true);
    assert.equal(file.link, 'tall.mp4');
    const hits = normalizePexelsVideos({
      videos: [{
        id: 9,
        url: 'https://www.pexels.com/video/9',
        user: { name: 'Ada' },
        video_files: [{ link: 'tall.mp4', width: 1080, height: 1920, quality: 'hd' }]
      }]
    }, true);
    assert.equal(hits[0].user, 'Ada');
    assert.equal(takeUnused(hits, new Set(['pexels:9'])), null);
    assert.equal(takeUnused(hits, new Set()).id, 9);
  });

  it('reads pixabay illustrations and pexels photos', () => {
    const images = normalizePixabayImages({ hits: [{ id: 4, largeImageURL: 'https://pixabay.example/a.jpg', pageURL: 'https://pixabay.com/a', user: 'Bea', imageWidth: 1000, imageHeight: 1600 }] });
    assert.equal(images[0].kind, 'image');
    const photos = normalizePexelsPhotos({ photos: [{ id: 5, src: { large: 'https://images.pexels.com/p.jpg' }, photographer: 'Cam', width: 800, height: 1200, url: 'https://www.pexels.com/photo/5' }] });
    assert.equal(photos[0].provider, 'pexels');
    assert.match(cleanQuery('scary shark!!!', { kids: true }), /cartoon/);
  });

  it('does not call the network when both keys are missing', async () => {
    let called = 0;
    const fetchImpl = async () => { called += 1; throw new Error('should not fetch'); };
    assert.deepEqual(await searchVideos('airplane', { fetchImpl }), []);
    assert.deepEqual(await searchIllustrations('duck', { kids: true, fetchImpl }), []);
    assert.equal(called, 0);
  });

  it('falls through from Pexels to Pixabay and keeps kids on illustrations', async () => {
    process.env.PEXELS_API_KEY = 'pex';
    process.env.PIXABAY_API_KEY = 'pix';
    const urls = [];
    const fetchImpl = async (url) => {
      urls.push(url);
      if (String(url).includes('pexels.com/videos')) {
        return { ok: false, status: 500, json: async () => ({}) };
      }
      if (String(url).includes('/api/videos')) {
        return {
          ok: true,
          json: async () => ({ hits: [{ id: 7, pageURL: 'https://pixabay.com/v', user: 'Dee', videos: { medium: { url: 'https://cdn.pixabay.com/v.mp4', width: 1080, height: 1920 } } }] })
        };
      }
      return {
        ok: true,
        json: async () => ({ hits: [{ id: 8, largeImageURL: 'https://pixabay.example/i.jpg', pageURL: 'https://pixabay.com/i', user: 'Eve' }] })
      };
    };
    const videos = await searchVideos('jet', { vertical: true, fetchImpl });
    assert.equal(videos[0].provider, 'pixabay');
    assert.equal(videos[0].id, 7);
    const pictures = await searchIllustrations('duck', { kids: true, fetchImpl });
    assert.ok(pictures.every((hit) => hit.kind === 'image'));
    assert.ok(urls.some((url) => url.includes('image_type=vector')));
  });

  it('splits a long scene into moving shots that add up, on sentence boundaries', () => {
    const shots = planShots('The window has a tiny hole. It keeps the cabin pressure even.', 9);
    assert.ok(shots.length >= 2);
    const sum = shots.reduce((total, shot) => total + shot.duration, 0);
    assert.ok(Math.abs(sum - 9) < 0.05);
    assert.ok(shots.every((shot) => shot.duration >= 3 && shot.duration <= 6.05));
    assert.equal(planShots('Short line.', 3).length, 1);
  });

  it('retries transient stock and upload errors and does not retry credit failures', async () => {
    assert.equal(isTransientError(Object.assign(new Error('HTTP 503'), { retryable: true })), true);
    assert.equal(isTransientError(Object.assign(new Error('HTTP 402 insufficient credit'), { credit: true, retryable: false })), false);
    let calls = 0;
    const value = await withRetry(async () => {
      calls += 1;
      if (calls < 3) throw Object.assign(new Error('HTTP 503'), { retryable: true });
      return 'ok';
    }, { attempts: 4, sleepFn: async () => {}, label: 'test' });
    assert.equal(value, 'ok');
    assert.equal(calls, 3);
  });

  it('defaults both channels to free unless a variable or config says otherwise', () => {
    assert.equal(resolveVideoMode({ id: 'channel1' }, {}), 'free');
    assert.equal(resolveVideoMode({ id: 'channel2', madeForKids: true }, {}), 'free');
    assert.equal(resolveVideoMode({ videoMode: 'clips' }, {}), 'clips');
    assert.equal(resolveVideoMode({ videoMode: 'free' }, { VIDEO_MODE: 'stills' }), 'stills');
    process.env.VIDEO_MODE = 'free';
    assert.equal(videoMode(), 'free');
  });
});
