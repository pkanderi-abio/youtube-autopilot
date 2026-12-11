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
  searchForShot,
  searchFree
} from '../src/lib/stock.js';
import { anchorQueries, chooseRelevant, keywordOverlap, rejectionReason } from '../src/lib/relevance.js';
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
      if (decodeURIComponent(String(url)).includes('filetype:bitmap')) {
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
  const real = (n, imagery, relevant = imagery === 'real') => Array.from({ length: n }, () => ({ imagery, relevant }));

  it('fails a video of cards, silence, or the wrong length, and passes at 80%', () => {
    const cards = assessGate({ scenes: real(5, 'card'), audioSeconds: 40, videoSeconds: 40, maxVolumeDb: -12 });
    assert.equal(cards.ok, false);
    assert.match(cards.reasons.join(' '), /under 80%/);
    const quiet = assessGate({ scenes: real(5, 'real'), audioSeconds: 40, videoSeconds: 40, maxVolumeDb: -70 });
    assert.match(quiet.reasons.join(' '), /silent/);
    const short = assessGate({ scenes: real(5, 'real'), audioSeconds: 40, videoSeconds: 20, maxVolumeDb: -12 });
    assert.match(short.reasons.join(' '), /duration is off/);
    const unmarked = assessGate({
      scenes: [...real(4, 'real'), { imagery: 'real', relevant: false }],
      audioSeconds: 40,
      videoSeconds: 41,
      maxVolumeDb: -18
    });
    assert.equal(unmarked.ok, true);
    assert.equal(unmarked.real, 4);
    const offTopic = assessGate({
      scenes: [...real(3, 'real'), ...real(2, 'real', false)],
      audioSeconds: 40,
      videoSeconds: 40,
      maxVolumeDb: -18
    });
    assert.equal(offTopic.ok, false);
    assert.match(sceneRows([{ scene: 0, shot: 0, provider: 'commons', query: 'canal', score: 1, reason: 'keyword overlap', real: true }]), /commons/);
    assert.match(sceneRows([{ scene: 0, shot: 0, provider: 'commons', query: 'canal', score: 1, reason: 'keyword overlap', real: true }]), /keyword overlap/);
  });
});

const BAARLE_SCANS = [
  [91588813, 'File:Layout guide for small meat plants (IA layoutguideforsm1057bras).pdf'],
  [93324886, 'File:The lighting of school-rooms; a manual for school boards, architects, superintendents and teachers (IA lightingofschool00rowe).pdf'],
  [93345168, 'File:Main-street (IA mainstreet00hawt).pdf'],
  [93421685, 'File:Old Park street and its vicinity (IA oldparkstreetits02lawr).pdf'],
  [95143163, 'File:The encyclopædia of municipal and sanitary engineering; a handy working guide in all matters connected with municipal and sanitary engineering and administration (IA encyclopdiaofm00maxwrich).pdf'],
  [98200268, 'File:Junior Red Cross News 1920-10- Vol 2 Iss 2 (IA sim american-red-cross-youth-news 1920-10 2 2).pdf'],
  [98200280, 'File:Junior Red Cross News 1920-11- Vol 2 Iss 3 (IA sim american-red-cross-youth-news 1920-11 2 3).pdf']
];

describe('imagery relevance', () => {
  it('rejects the Baarle run PDF scans, page files, and diagrams', () => {
    for (const [id, title] of BAARLE_SCANS) {
      const reason = rejectionReason({
        provider: 'commons',
        id,
        title,
        mime: 'application/pdf',
        width: 1200,
        height: 1600,
        categories: 'Scans from the Internet Archive|Books uploaded by Fæ',
        description: 'Baarle-Nassau is mentioned in the scan'
      });
      assert.match(reason, /scan/, title);
    }
    assert.equal(rejectionReason({
      provider: 'commons', title: 'File:Atlas page 12.jpg', mime: 'image/jpeg', width: 2000, height: 2000
    }), 'page scan');
    assert.equal(rejectionReason({
      provider: 'commons', title: 'File:Baarle-Nassau map.png', mime: 'image/png', width: 2000, height: 1400, categories: 'Maps of Belgium'
    }, { query: 'Baarle-Nassau border marking' }), 'map or diagram');
    assert.equal(rejectionReason({
      provider: 'commons', title: 'File:Baarle-Nassau map.png', mime: 'image/png', width: 2000, height: 1400
    }, { query: 'Baarle-Nassau map' }), '');
    assert.equal(rejectionReason({
      provider: 'commons', title: 'File:Strip.jpg', mime: 'image/jpeg', width: 4000, height: 400
    }), 'aspect');
    const pages = Object.fromEntries(BAARLE_SCANS.map(([id, title]) => [id, {
      pageid: id,
      title,
      imageinfo: [{
        url: `https://upload.wikimedia.org/${id}.pdf`,
        mime: 'application/pdf',
        width: 1200,
        height: 1600,
        extmetadata: {
          LicenseShortName: { value: 'Public domain' },
          Categories: { value: 'Scans from the Internet Archive' }
        }
      }]
    }]));
    assert.deepEqual(normalizeCommons({ query: { pages } }), []);
  });

  it('keeps a named-entity photo and drops an unrelated building', () => {
    const door = { provider: 'commons', id: 1, kind: 'image', title: 'Door in Essex, Ohio', categories: 'Buildings in Ohio|Erie, Pennsylvania', query: 'building' };
    const stone = { provider: 'commons', id: 2, kind: 'image', title: 'Border stone in Baarle-Nassau', categories: 'Baarle-Nassau', query: 'Baarle-Nassau border marking' };
    assert.equal(keywordOverlap('Baarle-Nassau', door).ok, false);
    assert.equal(keywordOverlap('Baarle-Nassau', stone).ok, true);
    const chosen = chooseRelevant('Baarle-Nassau', [{ shot: 0, candidates: [door, stone] }]);
    assert.equal(chosen.get(0).id, 2);
    const rejected = chooseRelevant('Baarle-Nassau', [{ shot: 0, candidates: [stone] }], [
      { shot: 0, index: 0, yes: false, reason: 'not the enclave' }
    ]);
    assert.equal(rejected.size, 0);
    assert.deepEqual(anchorQueries('Baarle-Nassau', ['border marking', 'Baarle-Hertog street', 'enclave houses']).slice(0, 2), [
      'Baarle-Nassau border marking',
      'Baarle-Hertog street'
    ]);
  });

  it('searches the Commons category and video before stills, and skips scans', async () => {
    const urls = [];
    const fetchImpl = async (url) => {
      urls.push(String(url));
      const target = String(url);
      if (target.includes('categorymembers')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            query: {
              pages: {
                7: {
                  pageid: 7,
                  title: 'File:Baarle-Nassau street.webm',
                  imageinfo: [{
                    url: 'https://upload.wikimedia.org/baarle.webm',
                    mime: 'video/webm',
                    width: 1920,
                    height: 1080,
                    descriptionurl: 'https://commons.wikimedia.org/wiki/File:Baarle-Nassau_street.webm',
                    extmetadata: { LicenseShortName: { value: 'CC0' }, Categories: { value: 'Baarle-Nassau' } }
                  }]
                },
                98200268: {
                  pageid: 98200268,
                  title: BAARLE_SCANS[5][1],
                  imageinfo: [{
                    url: 'https://upload.wikimedia.org/scan.pdf',
                    thumburl: 'https://upload.wikimedia.org/scan.jpg',
                    mime: 'application/pdf',
                    width: 1091,
                    height: 1589,
                    extmetadata: {
                      LicenseShortName: { value: 'Public domain' },
                      Categories: { value: 'Scans from the Internet Archive' },
                      ImageDescription: { value: 'Baarle-Nassau' }
                    }
                  }]
                }
              }
            }
          })
        };
      }
      if (target.includes('/v1/videos/')) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ results: [], query: { pages: {} }, hits: [], videos: [], collection: { items: [] } }) };
    };
    const hits = await searchForShot({
      queries: ['Baarle-Nassau border marking', 'Baarle-Hertog street'],
      entity: 'Baarle-Nassau',
      category: 'Baarle-Nassau',
      fetchImpl
    });
    assert.equal(hits[0].kind, 'video');
    assert.equal(hits[0].id, 7);
    assert.equal(hits.some((hit) => hit.id === 98200268), false);
    const decoded = urls.map((url) => decodeURIComponent(url));
    assert.match(decoded[0], /categorymembers/);
    assert.ok(decoded.some((url) => url.includes('filetype:webm')));
    assert.ok(decoded.some((url) => url.includes('/v1/videos/')));
    assert.ok(decoded.findIndex((url) => url.includes('filetype:webm')) < decoded.findIndex((url) => url.includes('filetype:bitmap')));
  });
});
