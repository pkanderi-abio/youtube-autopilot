import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  attributionLine,
  bigEnough,
  broadenQuery,
  licenseAllowed,
  normalizeCommons,
  normalizeNasa,
  normalizeOpenverse,
  searchFree
} from '../src/lib/stock.js';
import { assessGate, sceneRows } from '../src/lib/quality.js';
import { isTransientError } from '../src/lib/retry.js';

const commonsPage = {
  query: {
    pages: {
      1: {
        pageid: 11,
        title: 'File:Wheel.webm',
        imageinfo: [{
          url: 'https://upload.wikimedia.org/wheel.webm',
          mime: 'video/webm',
          width: 1920,
          height: 1080,
          descriptionurl: 'https://commons.wikimedia.org/wiki/File:Wheel.webm',
          extmetadata: {
            LicenseShortName: { value: 'CC BY-SA 4.0' },
            Artist: { value: '<a href="https://example.test">Ada</a>' }
          }
        }]
      },
      2: {
        pageid: 12,
        imageinfo: [{
          url: 'https://upload.wikimedia.org/nc.jpg',
          mime: 'image/jpeg',
          width: 2000,
          height: 2000,
          extmetadata: { LicenseShortName: { value: 'CC BY-NC 4.0' } }
        }]
      },
      3: {
        pageid: 13,
        imageinfo: [{
          url: 'https://upload.wikimedia.org/nd.jpg',
          mime: 'image/jpeg',
          width: 2000,
          height: 2000,
          extmetadata: { LicenseShortName: { value: 'CC BY-ND 2.0' } }
        }]
      }
    }
  }
};

describe('keyless imagery', () => {
  it('keeps CC0, public domain, CC BY, and CC BY-SA, and drops NC and ND', () => {
    assert.equal(licenseAllowed('CC0'), true);
    assert.equal(licenseAllowed('Public domain'), true);
    assert.equal(licenseAllowed('CC BY 4.0'), true);
    assert.equal(licenseAllowed('CC BY-SA 4.0'), true);
    assert.equal(licenseAllowed('CC BY-NC 4.0'), false);
    assert.equal(licenseAllowed('CC BY-ND 2.0'), false);
    const hits = normalizeCommons(commonsPage);
    assert.deepEqual(hits.map((hit) => hit.id), [11]);
    assert.equal(hits[0].user, 'Ada');
    assert.equal(hits[0].kind, 'video');
    assert.match(attributionLine(hits[0]), /Ada, CC BY-SA 4.0/);
    assert.equal(attributionLine({ license: 'Pexels', user: 'Bea' }), '');
    assert.equal(attributionLine({ license: 'Public domain', user: 'NASA' }), '');
  });

  it('reads Openverse and NASA and ignores a tiny picture when the size is known', () => {
    const openverse = normalizeOpenverse({
      results: [
        { id: 'ov1', url: 'https://openverse.example/a.jpg', license: 'by', license_version: '4.0', creator: 'Cam', width: 1600, height: 1200, foreign_landing_url: 'https://openverse.example/page' },
        { id: 'ov2', url: 'https://openverse.example/b.jpg', license: 'by-nc', width: 1600, height: 1200 }
      ]
    });
    assert.equal(openverse.length, 1);
    assert.equal(openverse[0].license, 'CC BY 4.0');
    const nasa = normalizeNasa({
      collection: { items: [{ links: [{ href: 'https://images-assets.nasa.gov/a.jpg' }], data: [{ nasa_id: 'PIA1' }] }] }
    });
    assert.equal(nasa[0].provider, 'nasa');
    assert.equal(nasa[0].license, 'Public domain');
    assert.equal(bigEnough(400, 400), false);
    assert.equal(bigEnough(1080, 1920), true);
    assert.equal(bigEnough(0, 0), true);
  });

  it('walks Pexels, Pixabay, Commons, Openverse, then NASA, and shortens the query', async () => {
    assert.deepEqual(broadenQuery('Falkirk Wheel canal'), ['Falkirk Wheel canal', 'Falkirk Wheel', 'Falkirk']);
    const urls = [];
    const fetchImpl = async (url, options) => {
      urls.push(String(url));
      assert.match(options.headers['User-Agent'], /YouTubeAutopilot/);
      if (String(url).includes('commons.wikimedia.org') && !String(url).includes('filetype')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            query: {
              pages: {
                9: {
                  pageid: 9,
                  imageinfo: [{
                    url: 'https://upload.wikimedia.org/lock.jpg',
                    mime: 'image/jpeg',
                    width: 1600,
                    height: 1200,
                    descriptionurl: 'https://commons.wikimedia.org/wiki/File:Lock.jpg',
                    extmetadata: { LicenseShortName: { value: 'CC0' }, Artist: { value: 'Ada' } }
                  }]
                }
              }
            }
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({ results: [], collection: { items: [] }, hits: [], videos: [], query: { pages: {} } }) };
    };
    const hits = await searchFree('canal lock', { vertical: true, kids: false, fetchImpl });
    assert.equal(hits[0].provider, 'commons');
    assert.equal(urls.some((url) => url.includes('api.pexels.com')), false);
    assert.ok(urls.some((url) => url.includes('commons.wikimedia.org')));
    assert.ok(urls.some((url) => url.includes('api.openverse.org')));
    assert.ok(urls.some((url) => url.includes('images-api.nasa.gov')));
  });

  it('does not ask NASA for a kids illustration search', async () => {
    const urls = [];
    const fetchImpl = async (url) => {
      urls.push(String(url));
      return { ok: true, status: 200, json: async () => ({ results: [], query: { pages: {} } }) };
    };
    await searchFree('duck', { kids: true, fetchImpl });
    assert.equal(urls.some((url) => url.includes('nasa.gov')), false);
    assert.equal(urls.some((url) => url.includes('videos/search')), false);
    assert.ok(urls.some((url) => url.includes('openverse.org')));
  });

  it('treats an Edge TTS 429 as retryable', () => {
    assert.equal(isTransientError(Object.assign(new Error('edge tts HTTP 429: too many requests'), { retryable: true })), true);
    assert.equal(isTransientError(new Error('HTTP 429')), true);
  });
});

describe('quality gate', () => {
  const real = (n, imagery) => Array.from({ length: n }, () => ({ imagery }));

  it('fails a video of cards, silence, or the wrong length, and passes at 80%', () => {
    const cards = assessGate({ scenes: real(5, 'card'), audioSeconds: 40, videoSeconds: 40, maxVolumeDb: -12 });
    assert.equal(cards.ok, false);
    assert.match(cards.reasons.join(' '), /under 80%/);
    const quiet = assessGate({ scenes: real(5, 'real'), audioSeconds: 40, videoSeconds: 40, maxVolumeDb: -70 });
    assert.match(quiet.reasons.join(' '), /silent/);
    const short = assessGate({ scenes: real(5, 'real'), audioSeconds: 40, videoSeconds: 20, maxVolumeDb: -12 });
    assert.match(short.reasons.join(' '), /duration is off/);
    const ok = assessGate({ scenes: [...real(4, 'real'), ...real(1, 'card')], audioSeconds: 40, videoSeconds: 41, maxVolumeDb: -18 });
    assert.equal(ok.ok, true);
    assert.match(sceneRows([{ scene: 0, shot: 0, provider: 'commons', query: 'canal', real: true }]), /commons/);
  });
});
