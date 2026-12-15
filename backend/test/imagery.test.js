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
  cleanQuery,
  searchForShot,
  searchFree
} from '../src/lib/stock.js';
import { anchorQueries, autoAccept, chooseRelevant, compactCandidateLine, relevancePrompt, extractRelevanceAnswers, keywordFallbackOk, keywordOverlap, kidsSearchQueries, rejectionReason, shotSearchQueries, usableWikidataHit } from '../src/lib/relevance.js';
import { reusableIllustration } from '../src/lib/freeVisuals.js';
import { relevanceModel, TEXT_RATES } from '../src/lib/xai.js';
import { parseJsonLoose } from '../src/lib/llm.js';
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
    assert.equal(decoded.some((url) => url.includes('(filetype:')), false);
    assert.ok(decoded.some((url) => url.includes('filetype:video')));
    assert.ok(decoded.some((url) => url.includes('/v1/videos/')));
    assert.ok(decoded.findIndex((url) => url.includes('filetype:video')) < decoded.findIndex((url) => url.includes('filetype:bitmap')));
  });

  it('keeps an arrested-landing photo for a carrier subject and drops scans, lists, and other places', async () => {
    const landing = {
      pageid: 42,
      title: 'File:F-18 Hornet arrested landing aboard the aircraft carrier.jpg',
      imageinfo: [{
        url: 'https://upload.wikimedia.org/landing.jpg',
        mime: 'image/jpeg',
        width: 3000,
        height: 2000,
        descriptionurl: 'https://commons.wikimedia.org/wiki/File:Landing.jpg',
        extmetadata: {
          LicenseShortName: { value: 'Public domain' },
          ImageDescription: { value: 'An F/A-18 catches the arresting cable with its tail hook on the flight deck' },
          Categories: { value: 'Aircraft landings on aircraft carriers' }
        }
      }]
    };
    const clip = {
      pageid: 43,
      title: 'File:F-35C carrier landing.webm',
      imageinfo: [{
        url: 'https://upload.wikimedia.org/landing.webm',
        mime: 'video/webm',
        width: 1280,
        height: 720,
        extmetadata: {
          LicenseShortName: { value: 'Public domain' },
          ImageDescription: { value: 'F-35C arrested landing on an aircraft carrier with the tail hook down' }
        }
      }]
    };
    const fetchImpl = async (url) => {
      const target = decodeURIComponent(String(url));
      const pages = {};
      if (target.includes('categorymembers')) {
        pages[98200268] = {
          pageid: 98200268,
          title: BAARLE_SCANS[5][1],
          imageinfo: [{
            url: 'https://upload.wikimedia.org/scan.pdf',
            mime: 'application/pdf',
            width: 1200,
            height: 1600,
            extmetadata: { LicenseShortName: { value: 'Public domain' }, ImageDescription: { value: 'aircraft carrier' } }
          }]
        };
        pages[7] = {
          pageid: 7,
          title: 'File:Countries who are currently, or have in the past, operated aircraft carriers.png',
          imageinfo: [{
            url: 'https://upload.wikimedia.org/countries.png',
            mime: 'image/png',
            width: 1357,
            height: 628,
            extmetadata: { LicenseShortName: { value: 'CC BY-SA 4.0' }, Categories: { value: 'Aircraft carriers' } }
          }]
        };
        pages[8] = {
          pageid: 8,
          title: 'File:Ai generated speculative new chinese aircraft carrier.jpg',
          imageinfo: [{
            url: 'https://upload.wikimedia.org/ai.jpg',
            mime: 'image/jpeg',
            width: 1376,
            height: 768,
            extmetadata: { LicenseShortName: { value: 'Public domain' } }
          }]
        };
      } else if (target.includes('filetype:video')) {
        pages[43] = clip;
      } else if (target.includes('filetype:bitmap')) {
        pages[42] = landing;
        pages[99] = {
          pageid: 99,
          title: 'File:Door in Essex, Ohio.jpg',
          imageinfo: [{
            url: 'https://upload.wikimedia.org/door.jpg',
            mime: 'image/jpeg',
            width: 2000,
            height: 2000,
            extmetadata: { LicenseShortName: { value: 'CC0' }, ImageDescription: { value: 'A door on a house' } }
          }]
        };
      }
      if (target.includes('/v1/videos/')) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ query: { pages }, results: [], hits: [], videos: [], collection: { items: [] } }) };
    };
    const hits = await searchForShot({
      queries: ['aircraft carrier jet landing tailhook', 'tailhook flight deck'],
      entity: 'aircraft carrier',
      category: 'Aircraft carriers',
      fetchImpl
    });
    assert.equal(hits.some((hit) => [98200268, 7, 8, 99].includes(hit.id)), false);
    assert.equal(hits[0].kind, 'video');
    assert.equal(hits[0].id, 43);
    assert.ok(hits.some((hit) => hit.id === 42));
    const tailhook = keywordOverlap('tailhook', {
      provider: 'commons',
      origin: 'category',
      title: 'File:A-6E VA-34 landing on USS America (CV-66) 1983.JPEG',
      categories: 'Tail hooks (aircraft)|Aircraft landings on aircraft carriers',
      description: 'landing on the aircraft carrier USS America'
    });
    assert.equal(tailhook.ok, true);
    assert.ok(tailhook.score >= 0.5);
    const rescued = chooseRelevant('tailhook', [{
      shot: 0,
      candidates: [{ provider: 'commons', id: 20009693, kind: 'image', title: 'File:A-6E landing.JPEG', needsGrok: true }]
    }], [{ shot: 0, index: 0, yes: true, reason: 'deck approach' }]);
    assert.equal(rescued.get(0).relevant, true);
    assert.ok(rescued.get(0).score >= 0.5);
    const kept = chooseRelevant('aircraft carrier', [{
      shot: 0,
      candidates: [{
        provider: 'commons',
        id: 42,
        kind: 'image',
        title: landing.title,
        description: 'An F/A-18 catches the arresting cable with its tail hook on the flight deck',
        categories: 'Aircraft landings on aircraft carriers',
        sceneScore: 1,
        query: 'aircraft carrier jet landing tailhook'
      }]
    }], [{ shot: 0, index: 0, yes: false, reason: 'generic object' }]);
    assert.equal(kept.get(0).id, 42);
    const shuttle = chooseRelevant('aircraft carrier', [{
      shot: 0,
      candidates: [{
        provider: 'commons',
        id: 9,
        kind: 'video',
        title: 'File:Shuttle Carrier Aircraft.webm',
        description: 'NASA 747 ferrying the space shuttle',
        sceneScore: 0.5
      }]
    }], [{ shot: 0, index: 0, yes: false, reason: 'shuttle carrier' }]);
    assert.equal(shuttle.size, 0);
    assert.equal(keywordOverlap('aircraft carrier', { title: 'File:Boeing 737 airliner.jpg', description: 'A commercial airplane' }).ok, false);
    assert.equal(keywordOverlap('hydraulic engines', { title: 'Arresting gear engine', description: 'Hydraulic arresting gear below the deck' }).ok, true);
    assert.match(rejectionReason({
      provider: 'commons',
      title: 'File:Countries who are currently, or have in the past, operated aircraft carriers.png',
      mime: 'image/png',
      width: 1357,
      height: 628
    }), /map or diagram/);
    assert.equal(rejectionReason({
      provider: 'commons',
      title: 'File:Ai generated speculative new chinese aircraft carrier.jpg',
      mime: 'image/jpeg',
      width: 1376,
      height: 768
    }), 'generated image');
    assert.equal(rejectionReason({
      provider: 'commons',
      kind: 'video',
      title: 'File:Cable snap.webm',
      mime: 'video/webm',
      width: 960,
      height: 720
    }), '');
    assert.equal(shotSearchQueries(['aircraft carrier jet landing tailhook'], 'tailhook')[0], 'aircraft carrier jet landing tailhook');
    assert.equal(shotSearchQueries(['aircraft carrier arrested landing overhead'], 'aircraft carrier')[1], 'aircraft carrier');
    assert.ok(shotSearchQueries(['aircraft carrier jet landing tailhook'], 'tailhook').includes('aircraft carrier jet landing'));
    assert.ok(shotSearchQueries(['tailhook'], 'tailhook').includes('tail hook'));
    const overhead = {
      provider: 'commons',
      id: 50,
      kind: 'image',
      title: 'File:Overhead arrested landing.jpg',
      description: 'An aircraft makes an arrested landing',
      categories: 'Aircraft landings',
      query: 'aircraft carrier arrested landing overhead'
    };
    assert.equal(keywordFallbackOk('aircraft carrier', overhead).ok, true);
    assert.notEqual(overhead.origin, 'category');
    const actionPick = chooseRelevant('tailhook', [{
      shot: 0,
      candidates: [
        {
          provider: 'commons', id: 60, kind: 'image', sceneScore: 0.5,
          title: 'File:Air Expo T-28 Tailhook.jpg',
          description: 'Tailhook on display at the air expo',
          query: 'tailhook arrested landing'
        },
        {
          provider: 'commons', id: 61, kind: 'image', sceneScore: 0.5,
          title: 'File:Hornet landing.jpg',
          description: 'The tailhook catches the wire during an arrested landing',
          query: 'tailhook arrested landing'
        }
      ]
    }], []);
    assert.equal(actionPick.get(0).id, 61);
    assert.equal(usableWikidataHit('bolter', { label: 'Bolter', description: 'family name' }), false);
    assert.equal(usableWikidataHit('aircraft carrier', { label: 'Aircraft Carrier Survival', description: '2022 video game' }), false);
    assert.equal(usableWikidataHit('aircraft carrier', { label: 'aircraft carrier', description: 'warship that launches and recovers aircraft' }), true);
    assert.equal(usableWikidataHit('tailhook', { label: 'tailhook', description: '' }), false);
  });

  it('reads a relevance answer that is missing a comma or cut off mid-array', () => {
    const missingComma = '{"answers":[{"shot":0,"index":0,"yes":true,"reason":"tail hook on the deck"} {"shot":1,"index":0,"yes":false,"reason":"country list"}]}';
    const parsed = parseJsonLoose(missingComma);
    assert.equal(parsed.answers[0].yes, true);
    assert.equal(parsed.answers[1].yes, false);
    const truncated = '{"answers":[{"shot":0,"index":1,"yes":true,"reason":"arrested landing"},{"shot":2,"index":0,"yes":false,"reason":"map of cou';
    const answers = extractRelevanceAnswers(truncated);
    assert.equal(answers.length, 1);
    assert.equal(answers[0].shot, 0);
    assert.equal(answers[0].index, 1);
    assert.equal(answers[0].yes, true);
    assert.equal(autoAccept('tailhook', { origin: 'category', title: 'File:Museum piece.jpg' }), true);
    assert.equal(autoAccept('aircraft carrier', {
      title: 'File:USS Nimitz aircraft carrier.jpg',
      description: 'A carrier at sea'
    }), true);
    assert.equal(autoAccept('aircraft carrier', { title: 'File:Door in Essex.jpg', description: 'a door' }), false);
    const line = compactCandidateLine(3, 'aircraft carrier', {
      title: `File:${'A'.repeat(200)}.jpg`,
      description: 'THIS DESCRIPTION MUST NOT APPEAR',
      categories: 'Aircraft carriers|Naval ships|Flight decks|Extra category'
    });
    assert.equal(line.includes('THIS DESCRIPTION'), false);
    assert.equal(line.includes('Extra category'), false);
    assert.equal(line.includes('A'.repeat(81)), false);
    const prompt = relevancePrompt([{
      id: 3,
      entity: 'aircraft carrier',
      candidate: { title: 'File:Landing.jpg', categories: 'Aircraft carriers', description: 'long description should stay out' }
    }]);
    assert.equal(prompt.includes('long description'), false);
    assert.match(prompt, /\{"answers":\[\{"id":0,"ok":true\}\]\}/);
    const big = relevancePrompt(Array.from({ length: 16 }, (_, id) => ({
      id,
      entity: 'aircraft carrier',
      candidate: { title: 'x'.repeat(200), categories: 'Alpha|Beta|Gamma|Delta' }
    })));
    const inputTokens = Math.ceil(big.length / 4);
    const outputTokens = 20 + 16 * 8;
    const rate = TEXT_RATES[relevanceModel()];
    const relevanceUsd = inputTokens / 1e6 * rate.input + outputTokens / 1e6 * rate.output;
    const baseUsd = 12000 / 1e6 * 2 + 1800 / 1e6 * 6;
    assert.ok(relevanceUsd < 0.01);
    assert.ok(baseUsd + relevanceUsd > 0.03 && baseUsd + relevanceUsd < 0.05);
    const salvaged = extractRelevanceAnswers('not json {"shot":3,"index":0,"yes":false,"reason":"different ship"} trailing');
    assert.equal(salvaged[0].yes, false);
    assert.equal(salvaged[0].shot, 3);
    const compact = '{"answers":[{"id":0,"ok":true} {"id":1,"ok":false}]}';
    const compactParsed = parseJsonLoose(compact);
    assert.equal(compactParsed.answers[0].ok, true);
    assert.equal(compactParsed.answers[1].ok, false);
    const compactCut = '{"answers":[{"id":2,"ok":true},{"id":3,"ok":fal';
    const compactAnswers = extractRelevanceAnswers(compactCut);
    assert.equal(compactAnswers.length, 1);
    assert.equal(compactAnswers[0].index, 2);
    assert.equal(compactAnswers[0].yes, true);
  });
});

describe('kids illustrations', () => {
  it('drops style words and does not search a repeated cartoon', () => {
    assert.equal(cleanQuery('cartoon shiny red shoe buckle close cartoon', { kids: true }), 'red shoe buckle cartoon');
    assert.equal(cleanQuery('cartoon red doorknocker round door pastel cartoon', { kids: true }), 'red door knocker cartoon');
    assert.equal(cleanQuery('cartoon kindling sticks lifted from sunny cartoon', { kids: true }), 'sticks cartoon');
    const shark = cleanQuery('scary shark!!!', { kids: true });
    assert.match(shark, /cartoon/);
    assert.equal((shark.match(/cartoon/g) || []).length, 1);
    assert.deepEqual(
      kidsSearchQueries('yellow hen', ['plump friendly cartoon yellow hen waving cartoon']),
      ['yellow hen', 'hen', 'hen clipart']
    );
    const sticks = kidsSearchQueries('kindling', ['cartoon kindling row straight green grass cartoon']);
    assert.equal(sticks.includes('kindling') || sticks.includes('grass'), false);
    assert.ok(sticks.includes('sticks clipart'));
    assert.equal(keywordOverlap('yellow hen', { title: 'Hen clipart vector', categories: 'cartoon|chicken' }, { kids: true }).ok, true);
    assert.equal(keywordOverlap('hen', { title: 'Otter Tail County Henning Highlight' }, { kids: true }).ok, false);
    assert.equal(keywordOverlap('hen', { title: 'Shoe buckle' }, { kids: true }).ok, false);
    assert.equal(keywordOverlap('yellow hen', { title: 'Chicken clipart, farm animal' }, { kids: true }).ok, true);
  });

  it('keeps a later clip-art hit when the first kids query has no relevant illustration', async () => {
    const urls = [];
    const fetchImpl = async (url, options) => {
      const target = decodeURIComponent(String(url));
      urls.push(target);
      assert.match(options.headers['User-Agent'], /YouTubeAutopilot/);
      if (target.includes('api.openverse.org')) {
        if (!target.includes('clipart')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              results: [
                {
                  id: 'map1',
                  title: 'Otter Tail County Minnesota Incorporated and Unincorporated areas Henning Highlight',
                  url: 'https://openverse.example/map.jpg',
                  license: 'by-sa',
                  license_version: '4.0',
                  width: 1200,
                  height: 900,
                  category: 'illustration'
                },
                {
                  id: 'shoe1',
                  title: 'Shoe buckle',
                  url: 'https://openverse.example/shoe.jpg',
                  license: 'cc0',
                  width: 1600,
                  height: 1400,
                  category: 'illustration',
                  tags: [{ name: 'shoe' }]
                }
              ]
            })
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            results: [
              {
                id: 'hen1',
                title: 'Hen clipart vector',
                url: 'https://openverse.example/hen.jpg',
                license: 'cc0',
                width: 4000,
                height: 4000,
                category: 'illustration',
                tags: [{ name: 'cartoon' }, { name: 'chicken' }]
              },
              {
                id: 'usb1',
                title: 'USB stick clipart',
                url: 'https://openverse.example/usb.jpg',
                license: 'cc0',
                width: 4000,
                height: 4000,
                category: 'illustration'
              }
            ]
          })
        };
      }
      if (target.includes('commons.wikimedia.org')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            query: {
              pages: {
                5: {
                  pageid: 5,
                  title: 'File:Hen book scan.pdf',
                  imageinfo: [{
                    url: 'https://upload.wikimedia.org/hen.pdf',
                    mime: 'application/pdf',
                    width: 1200,
                    height: 1600,
                    extmetadata: {
                      LicenseShortName: { value: 'Public domain' },
                      ImageDescription: { value: 'A yellow hen in a scanned book' }
                    }
                  }]
                },
                6: {
                  pageid: 6,
                  title: 'File:Rooster and hen silhouette.svg',
                  imageinfo: [{
                    url: 'https://upload.wikimedia.org/hen.svg',
                    thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/b/bb/Rooster_and_hen_silhouette.svg/1280px-Rooster_and_hen_silhouette.svg.png',
                    mime: 'image/svg+xml',
                    width: 564,
                    height: 576,
                    thumbwidth: 1280,
                    thumbheight: 1307,
                    descriptionurl: 'https://commons.wikimedia.org/wiki/File:Rooster_and_hen_silhouette.svg',
                    extmetadata: {
                      LicenseShortName: { value: 'CC0' },
                      ImageDescription: { value: 'rooster with hen' }
                    }
                  }]
                }
              }
            }
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({ results: [], query: { pages: {} }, hits: [], videos: [] }) };
    };
    const hits = await searchForShot({
      queries: ['plump friendly cartoon yellow hen waving cartoon'],
      entity: 'yellow hen',
      kids: true,
      fetchImpl
    });
    assert.equal(hits[0].id, 'hen1');
    assert.equal(hits.some((hit) => hit.id === 'map1' || hit.id === 'shoe1' || hit.id === 'usb1' || hit.id === 5), false);
    assert.equal(hits.some((hit) => hit.id === 6), true);
    assert.equal(hits.find((hit) => hit.id === 6).mime, 'image/png');
    const openverse = urls.filter((url) => url.includes('api.openverse.org'));
    assert.equal(openverse[0].includes('clipart'), false);
    assert.ok(openverse.some((url) => url.includes('clipart') && url.includes('category=illustration')));
    assert.equal(urls.some((url) => url.includes('nasa.gov') || url.includes('videos/search') || url.includes('pastel') || url.includes('plump') || url.includes('kindling')), false);
    assert.equal(urls.some((url) => url.includes('(filetype:')), false);
    assert.ok(urls.some((url) => url.includes('filetype:drawing')));
    const chosen = chooseRelevant('yellow hen', [{
      shot: 0,
      candidates: [
        { provider: 'openverse', id: 'shoe1', kind: 'image', title: 'Shoe buckle', query: 'yellow hen', sceneScore: 1 },
        ...hits
      ]
    }], [], new Set(), { kids: true });
    assert.equal(chosen.get(0).id, 'hen1');
    const sticks = chooseRelevant('sticks', [{
      shot: 0,
      candidates: [{ provider: 'openverse', id: 'usb1', kind: 'image', title: 'USB stick clipart', query: 'sticks', sceneScore: 1, width: 4000, height: 4000, mime: 'image/jpeg' }]
    }], [], new Set(), { kids: true });
    assert.equal(sticks.size, 0);
    const hen = { provider: 'openverse', id: 'hen1', title: 'Hen clipart vector', categories: 'chicken', image: '/tmp/hen.jpg', width: 4000, height: 4000, mime: 'image/jpeg' };
    const shoe = { provider: 'openverse', id: 'shoe1', title: 'Shoe buckle', image: '/tmp/shoe.jpg', width: 1600, height: 1400, mime: 'image/jpeg' };
    assert.equal(reusableIllustration('yellow hen', [shoe], true), null);
    assert.equal(reusableIllustration('yellow hen', [shoe, hen], true).id, 'hen1');
    const passed = assessGate({
      scenes: [...Array.from({ length: 4 }, () => ({ imagery: 'real', relevant: true })), { imagery: 'card', relevant: false }],
      audioSeconds: 25,
      videoSeconds: 25,
      maxVolumeDb: -12
    });
    assert.equal(passed.ok, true);
    const missed = assessGate({
      scenes: [{ imagery: 'real', relevant: true }, ...Array.from({ length: 4 }, () => ({ imagery: 'card', relevant: false }))],
      audioSeconds: 25,
      videoSeconds: 25,
      maxVolumeDb: -12
    });
    assert.equal(missed.ok, false);
  });
});
