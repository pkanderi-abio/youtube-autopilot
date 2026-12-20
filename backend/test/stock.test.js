import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  bestSizedFile,
  cleanQuery,
  creditName,
  normalizePexelsPhotos,
  normalizePexelsVideos,
  normalizePixabayImages,
  searchForShot,
  searchIllustrations,
  searchVideos
} from '../src/lib/stock.js';
import { keywordOverlap } from '../src/lib/relevance.js';
import { planShots } from '../src/lib/freeVisuals.js';
import { isTransientError, withRetry } from '../src/lib/retry.js';

describe('creditName', () => {
  it('keeps a name and cuts a license note down to one, without the email', () => {
    assert.equal(creditName('<a href="/wiki/User:Ada">Ada Lovelace</a>'), 'Ada Lovelace');
    assert.equal(creditName(`This illustration was made by ( User:Example ) and released under the license(s) above. ${'More words. '.repeat(9)}write to me (me example@example.com)`), 'Example');
    assert.equal(creditName('Ada ada@example.com'), 'Ada');
  });
});

describe('free stock', () => {
  const saved = {
    pexels: process.env.PEXELS_API_KEY,
    pixabay: process.env.PIXABAY_API_KEY
  };
  beforeEach(() => {
    delete process.env.PEXELS_API_KEY;
    delete process.env.PIXABAY_API_KEY;
  });
  afterEach(() => {
    for (const [key, value] of Object.entries({
      PEXELS_API_KEY: saved.pexels,
      PIXABAY_API_KEY: saved.pixabay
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
    assert.equal(hits[0].id, 9);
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

  it('uses pixabay photos (not vectors) for non-kids searches and avoids unnecessary pexels/openverse calls', async () => {
    process.env.PEXELS_API_KEY = 'pex';
    process.env.PIXABAY_API_KEY = 'pix';
    const urls = [];
    const fetchImpl = async (url) => {
      const target = String(url);
      urls.push(target);
      if (target.includes('pixabay.com/api/videos')) {
        return { ok: true, json: async () => ({ hits: [] }) };
      }
      if (target.includes('pixabay.com/api/')) {
        return {
          ok: true,
          json: async () => ({
            hits: Array.from({ length: 8 }, (_, i) => ({
              id: 100 + i,
              tags: 'brass compass navigation',
              largeImageURL: `https://pixabay.example/compass-${i}.jpg`,
              pageURL: `https://pixabay.com/compass-${i}`,
              user: 'Photog',
              imageWidth: 1920,
              imageHeight: 1280
            }))
          })
        };
      }
      return { ok: true, json: async () => ({ results: [], query: { pages: {} }, collection: { items: [] } }) };
    };
    const photos = await searchIllustrations('compass', { kids: false, vertical: false, fetchImpl });
    assert.equal(photos.length, 8);
    assert.ok(urls.some((u) => u.includes('image_type=photo')));
    assert.equal(urls.some((u) => u.includes('image_type=vector') || u.includes('image_type=illustration')), false);

    urls.length = 0;
    const hits = await searchForShot({ queries: ['compass', 'navigation compass'], entity: 'compass', kids: false, vertical: false, limit: 4, fetchImpl });
    assert.equal(hits.length, 4);
    assert.equal(urls.some((u) => u.includes('api.openverse.org/v1/images')), false);
    assert.equal(urls.some((u) => u.includes('api.pexels.com/v1/search')), false);
  });

  it('matches 3-letter entities like "sea ice" and still runs primary photo search after videos fill the pool', async () => {
    assert.equal(keywordOverlap('sea ice', { title: 'Floating sea ice in the Weddell Sea' }).ok, true);
    process.env.PIXABAY_API_KEY = 'pix';
    const fetchImpl = async (url) => {
      const target = String(url);
      if (target.includes('pixabay.com/api/videos')) {
        return {
          ok: true,
          json: async () => ({
            hits: Array.from({ length: 4 }, (_, i) => ({
              id: 200 + i,
              tags: 'floating sea ice ocean',
              pageURL: `https://pixabay.com/v/${i}`,
              user: 'Vid',
              videos: { medium: { url: `https://cdn.pixabay.com/ice-${i}.mp4`, width: 1920, height: 1080 } }
            }))
          })
        };
      }
      if (target.includes('pixabay.com/api/')) {
        return {
          ok: true,
          json: async () => ({
            hits: [{
              id: 300,
              tags: 'arctic sea ice floes',
              largeImageURL: 'https://pixabay.example/sea-ice.jpg',
              pageURL: 'https://pixabay.com/sea-ice',
              user: 'Cam',
              imageWidth: 1920,
              imageHeight: 1080
            }]
          })
        };
      }
      return { ok: true, json: async () => ({ results: [], query: { pages: {} }, collection: { items: [] } }) };
    };
    const hits = await searchForShot({ queries: ['sea ice'], entity: 'sea ice', kids: false, vertical: false, limit: 6, fetchImpl });
    assert.ok(hits.some((h) => h.kind === 'video'));
    assert.ok(hits.some((h) => h.kind === 'image' && h.id === 300));
  });

  it('still searches photos after videos fill the pool, and keeps a still in the ranked list', async () => {
    process.env.PIXABAY_API_KEY = 'pix';
    process.env.PEXELS_API_KEY = 'pex';
    const urls = [];
    const fetchImpl = async (url) => {
      const target = String(url);
      urls.push(target);
      if (target.includes('pixabay.com/api/videos') || target.includes('pexels.com/videos')) {
        const videos = Array.from({ length: 8 }, (_, i) => ({
          id: 100 + i,
          tags: 'underwater shipwreck ocean',
          pageURL: `https://pixabay.com/v/${i}`,
          user: 'Vid',
          videos: { medium: { url: `https://cdn.pixabay.com/v-${i}.mp4`, width: 1080, height: 1920 } }
        }));
        if (target.includes('pexels')) {
          return {
            ok: true,
            json: async () => ({
              videos: videos.map((hit) => ({
                id: hit.id,
                url: hit.pageURL,
                user: { name: 'Vid' },
                video_files: [{ link: hit.videos.medium.url, width: 1080, height: 1920, quality: 'hd' }]
              }))
            })
          };
        }
        return { ok: true, json: async () => ({ hits: videos }) };
      }
      if (target.includes('pixabay.com/api/')) {
        return {
          ok: true,
          json: async () => ({
            hits: [{
              id: 300,
              tags: 'endurance wreck stern seabed shipwreck',
              largeImageURL: 'https://pixabay.example/wreck.jpg',
              pageURL: 'https://pixabay.com/wreck',
              user: 'Cam',
              imageWidth: 1920,
              imageHeight: 1080
            }]
          })
        };
      }
      if (decodeURIComponent(target).includes('filetype:bitmap')) {
        return {
          ok: true,
          json: async () => ({
            query: {
              pages: {
                9: {
                  pageid: 9,
                  title: 'File:The stern of the Endurance with the name and emblematic polestar.jpg',
                  imageinfo: [{
                    url: 'https://upload.wikimedia.org/endurance.jpg',
                    mime: 'image/jpeg',
                    width: 3840,
                    height: 2160,
                    extmetadata: {
                      LicenseShortName: { value: 'CC BY-SA 4.0' },
                      ImageDescription: { value: 'Photograph taken by Endurance22 expedition' },
                      Categories: { value: 'Shipwrecks|History of Antarctica' }
                    }
                  }]
                }
              }
            }
          })
        };
      }
      return { ok: true, json: async () => ({ results: [], query: { pages: {} }, collection: { items: [] }, videos: [], hits: [] }) };
    };
    const hits = await searchForShot({
      queries: ['Endurance shipwreck Weddell Sea'],
      entity: 'Endurance shipwreck',
      kids: false,
      vertical: true,
      limit: 6,
      fetchImpl
    });
    assert.ok(urls.some((url) => url.includes('pixabay.com/api/') && !url.includes('/videos')));
    assert.ok(urls.some((url) => decodeURIComponent(url).includes('filetype:bitmap')));
    assert.ok(hits.some((hit) => hit.kind === 'video'));
    assert.ok(hits.some((hit) => hit.kind === 'image' && (hit.id === 9 || hit.id === 300)));
  });

  it('reserves still slots when videos and photos tie so historic stills are not crowded out', async () => {
    process.env.PIXABAY_API_KEY = 'pix';
    const fetchImpl = async (url) => {
      const target = String(url);
      if (target.includes('pixabay.com/api/videos')) {
        return {
          ok: true,
          json: async () => ({
            hits: Array.from({ length: 6 }, (_, i) => ({
              id: 500 + i,
              tags: 'underwater shipwreck ocean',
              pageURL: `https://pixabay.com/v/${i}`,
              user: 'Vid',
              videos: { medium: { url: `https://cdn.pixabay.com/v-${i}.mp4`, width: 1080, height: 1920 } }
            }))
          })
        };
      }
      if (target.includes('pixabay.com/api/')) {
        return {
          ok: true,
          json: async () => ({
            hits: Array.from({ length: 4 }, (_, i) => ({
              id: 600 + i,
              tags: 'endurance shipwreck stern seabed',
              largeImageURL: `https://pixabay.example/wreck-${i}.jpg`,
              pageURL: `https://pixabay.com/wreck-${i}`,
              user: 'Cam',
              imageWidth: 1920,
              imageHeight: 1080
            }))
          })
        };
      }
      return { ok: true, json: async () => ({ results: [], query: { pages: {} }, collection: { items: [] } }) };
    };
    const hits = await searchForShot({
      queries: ['Endurance shipwreck'],
      entity: 'Endurance shipwreck',
      kids: false,
      vertical: true,
      limit: 4,
      fetchImpl
    });
    assert.ok(hits.some((h) => h.kind === 'video'));
    assert.ok(hits.some((h) => h.kind === 'image'), 'must keep stills alongside videos');
  });

  it('searches safe video clips for kids and ranks moving clips above clipart', async () => {
    process.env.PIXABAY_API_KEY = 'pix';
    const fetchImpl = async (url) => {
      const target = String(url);
      if (target.includes('pixabay.com/api/videos')) {
        return {
          ok: true,
          json: async () => ({
            hits: [{
              id: 700,
              tags: 'yellow rubber duck water',
              pageURL: 'https://pixabay.com/v/700',
              user: 'VidMaker',
              videos: { medium: { url: 'https://cdn.pixabay.com/duck.mp4', width: 1080, height: 1920 } }
            }]
          })
        };
      }
      if (target.includes('pixabay.com/api/')) {
        return {
          ok: true,
          json: async () => ({
            hits: [{
              id: 701,
              tags: 'duck clipart vector',
              largeImageURL: 'https://pixabay.example/duck-clipart.png',
              pageURL: 'https://pixabay.com/duck-701',
              user: 'OpenClipart-Vectors',
              imageWidth: 1200,
              imageHeight: 1200
            }]
          })
        };
      }
      return { ok: true, json: async () => ({ results: [], query: { pages: {} }, collection: { items: [] }, hits: [], videos: [] }) };
    };
    const hits = await searchForShot({
      queries: ['rubber duck', 'duck', 'duck clipart'],
      entity: 'duck',
      kids: true,
      vertical: true,
      limit: 4,
      fetchImpl
    });
    assert.equal(hits[0].kind, 'video');
    assert.equal(hits[0].id, 700);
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
});
