import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import sharp from 'sharp';
import { generateFreeVisuals, reusablePicture, simplerPictureSubject, pictureSubjectOk, standInPictureSubject, samePictureSubject } from '../src/lib/freeVisuals.js';
import { judgeRelevance } from '../src/lib/relevance.js';
import { assessGate } from '../src/lib/quality.js';

const rowsFor = (n) => Array.from({ length: n }, (_, id) => ({
  id, scene: id, line: 'A line.', entity: 'ship', candidate: { title: `Ship ${id}` }
}));
const idsIn = (prompt) => [...prompt.matchAll(/^(\d+) \|/gm)].map((m) => Number(m[1]));

describe('judgeRelevance', () => {
  it('checks every picture, in batches, and asks again for the ones skipped', async () => {
    const asked = [];
    const approved = await judgeRelevance(rowsFor(100), {
      complete: async (prompt) => {
        const ids = idsIn(prompt);
        asked.push(ids);
        return { answers: ids.filter((id) => asked.length > 2 || id !== 5).map((id) => ({ id, ok: id !== 7 })) };
      }
    });
    assert.deepEqual(asked.map((ids) => ids.length), [80, 20, 1]);
    assert.equal(approved.size, 99);
    assert.equal(approved.has(7), false);
    assert.equal(approved.has(5), true);
  });

  it('does not use a picture that never gets an answer', async () => {
    const approved = await judgeRelevance(rowsFor(2), { complete: async () => ({ answers: [{ id: 0, ok: true }] }) });
    assert.deepEqual([...approved], [0]);
  });

  it('fails the run when the model cannot be reached or never answers', async () => {
    const limit = Object.assign(new Error('daily limit'), { name: 'LlmError' });
    await assert.rejects(judgeRelevance(rowsFor(1), { complete: async () => { throw limit; } }), /daily limit/);
    await assert.rejects(judgeRelevance(rowsFor(1), { complete: async () => ({}) }), /no usable answer/);
  });

  it('keeps the whole answers of a cut-off reply', async () => {
    const raw = '{"answers":[{"id":0,"ok":true},{"id":1,"ok":tr';
    const approved = await judgeRelevance(rowsFor(2), {
      complete: async () => { throw Object.assign(new SyntaxError('cut off'), { raw }); }
    });
    assert.deepEqual([...approved], [0]);
  });
});

describe('simplerPictureSubject', () => {
  it('rejects a mood retry such as dark abyss and keeps a concrete wreck subject', () => {
    assert.equal(pictureSubjectOk('dark abyss'), false);
    assert.equal(pictureSubjectOk('underwater shipwreck'), true);
    const picked = simplerPictureSubject({
      entity: 'dark abyss',
      queries: ['dark abyss', 'abyss', 'dark'],
      topic: 'The Wreck of the Endurance Found 107 Years Later',
      scene: { narration: 'The wreck sits in the dark depths.', visual: 'dark abyss over the wreck' },
      previous: 'Endurance shipwreck resting seabed'
    });
    assert.match(picked.entity, /endurance|shipwreck|wreck/);
    assert.equal(picked.queries.some((query) => /abyss|dark/.test(query)), false);
    assert.equal(simplerPictureSubject({ entity: 'Pantheon', queries: ['Pantheon', 'Pantheon Rome'] }).entity, 'Pantheon');
  });

  it('replaces a repeated welcome-sign or stamp subject with a photographable stand-in', () => {
    assert.equal(samePictureSubject('international welcome sign country road', 'international welcome sign'), true);
    const picked = standInPictureSubject({
      entity: 'international welcome sign',
      queries: ['international welcome sign', 'welcome sign'],
      topic: '5 Countries You Can Visit Without a Passport Stamp',
      scene: { narration: 'Some borders now welcome you without a passport stamp.', visual: 'international welcome sign' },
      previous: 'international welcome sign country road',
      tried: ['international welcome sign country road', 'international welcome sign']
    });
    assert.doesNotMatch(picked.entity, /welcome|sign/);
    assert.match(picked.entity, /passport|stamp|border|countries/i);
    assert.equal(standInPictureSubject({
      entity: 'passport control',
      queries: ['passport control', 'passport'],
      previous: 'international welcome sign',
      tried: ['international welcome sign']
    }).entity, 'passport control');
  });
});

describe('reusablePicture', () => {
  const wall = { scene: 1, entity: 'Roman wall', image: 'wall.jpg', title: 'Roman wall' };
  it('repeats a picture for the same scene or subject, not for shared words', () => {
    assert.equal(reusablePicture(1, 'mortar', [wall]), wall);
    assert.equal(reusablePicture(4, 'roman wall', [wall]), wall);
    assert.equal(reusablePicture(4, 'Roman harbour', [wall]), null);
  });
});

describe('generateFreeVisuals', () => {
  const page = (id, title, categories) => ({
    pageid: id,
    title: `File:${title}.jpg`,
    imageinfo: [{
      url: `https://upload.wikimedia.org/${id}.jpg`, mime: 'image/jpeg', width: 1600, height: 1400,
      extmetadata: { LicenseShortName: { value: 'CC0' }, Categories: { value: categories } }
    }]
  });
  // Every search finds a newspaper that matches all the keywords. Only the
  // simpler subject, asked for after that is refused, finds a real photo.
  const jpeg = sharp({ create: { width: 900, height: 700, channels: 3, background: '#a63' } }).jpeg().toBuffer();
  const fetchImpl = async (url) => {
    const text = decodeURIComponent(String(url)).replace(/\+/g, ' ');
    const pages = {};
    if (text.includes('filetype:bitmap')) {
      pages[1] = page(1, 'Volcanic concrete bridge disaster in the news', 'Volcanic concrete');
      if (text.includes('Pantheon')) pages[2] = page(2, 'Pantheon Rome', 'Pantheon, Rome');
    }
    return {
      ok: true, status: 200, headers: { get: () => null },
      json: async () => ({ query: { pages }, results: [], collection: { items: [] }, search: [], entities: {} }),
      arrayBuffer: async () => new Uint8Array(await jpeg).buffer
    };
  };
  // looksOk: what the model says once it sees the picture itself.
  const run = async (approvePantheon, looksOk = true) => {
    const prompts = [];
    const shown = [];
    const script = { scenes: [{ narration: 'Volcanic concrete lasts.', visual: 'volcanic concrete', speechDuration: 3 }] };
    const complete = async (prompt, { images } = {}) => {
      prompts.push(prompt);
      if (images) {
        shown.push(...images);
        return { answers: images.map(({ label }) => ({ id: Number(label.match(/id (\d+)/)[1]), ok: looksOk })) };
      }
      if (prompt.startsWith('You approve pictures')) {
        return { answers: prompt.split('\n').filter((line) => /^\d+ \|/.test(line))
          .map((line) => ({ id: Number(line.split(' ')[0]), ok: approvePantheon && line.includes('Pantheon') })) };
      }
      const entity = prompt.startsWith('No usable picture') ? 'Pantheon' : 'volcanic concrete';
      return { scenes: [{ index: 0, entity, queries: [entity, `${entity} Rome`, entity] }] };
    };
    const out = await generateFreeVisuals({ format: 'short' }, script, mkdtempSync(path.join(tmpdir(), 'pic-')),
      { scenes: [{ index: 0 }] }, { fetchImpl, complete, topic: 'Roman concrete' });
    return { out, prompts, shown };
  };

  it('never uses a refused picture, and looks for a simpler subject instead', async () => {
    const { out, prompts, shown } = await run(true);
    assert.equal(out.sources.some((source) => source.id === 1), false);
    assert.equal(out.sources[0].id, 2);
    assert.equal(out.sceneLog[0].real, true);
    assert.equal(prompts.length, 5);
    const size = await sharp(shown[0].jpeg).metadata();
    assert.deepEqual([shown.length, size.width, size.height], [1, 288, 512]);
    assert.match(shown[0].label, /Spoken: "Volcanic concrete lasts\." Subject: Pantheon/);
    assert.match(prompts[2], /already tried: volcanic concrete/);
  });

  it('shows a card, which the gate counts, when nothing is approved', async () => {
    const { out } = await run(false);
    assert.deepEqual(out.sources.map((source) => source.provider), ['card']);
    assert.equal(out.sceneLog[0].real, false);
  });

  it('drops a picture whose title fits but which looks wrong', async () => {
    const { out, shown } = await run(true, false);
    assert.equal(shown.length, 1);
    assert.deepEqual(out.sources.map((source) => source.provider), ['card']);
  });

  it('replaces a vague retry subject and uses a real still of the topic', async () => {
    const jpeg = sharp({ create: { width: 900, height: 700, channels: 3, background: '#246' } }).jpeg().toBuffer();
    const fetchImpl = async (url) => {
      const text = decodeURIComponent(String(url)).replace(/\+/g, ' ');
      const pages = {};
      if (text.includes('filetype:bitmap')) {
        if (/hull|detail|abyss/.test(text)) {
          pages[1] = {
            pageid: 1,
            title: 'File:Newspaper page about a distant wreck.jpg',
            imageinfo: [{
              url: 'https://upload.wikimedia.org/news.jpg', mime: 'image/jpeg', width: 1600, height: 1400,
              extmetadata: { LicenseShortName: { value: 'CC0' }, Categories: { value: 'Newspapers' } }
            }]
          };
        } else if (/endurance|shipwreck|wreck/i.test(text)) {
          pages[4] = {
            pageid: 4,
            title: 'File:The stern of the Endurance.jpg',
            imageinfo: [{
              url: 'https://upload.wikimedia.org/endurance.jpg', mime: 'image/jpeg', width: 1600, height: 1400,
              extmetadata: { LicenseShortName: { value: 'CC0' }, Categories: { value: 'Shipwrecks' }, ImageDescription: { value: 'The wreck of the Endurance' } }
            }]
          };
        }
      }
      return {
        ok: true, status: 200, headers: { get: () => null },
        json: async () => ({ query: { pages }, results: [], collection: { items: [] }, search: [], entities: {} }),
        arrayBuffer: async () => new Uint8Array(await jpeg).buffer
      };
    };
    const script = {
      scenes: [{
        narration: 'The wreck sits in the dark depths of the Weddell Sea.',
        visual: 'dark abyss over the wreck',
        speechDuration: 3
      }]
    };
    const complete = async (prompt, { images } = {}) => {
      if (images) return { answers: images.map(({ label }) => ({ id: Number(label.match(/id (\d+)/)[1]), ok: true })) };
      if (prompt.startsWith('You approve pictures')) {
        return {
          answers: prompt.split('\n').filter((line) => /^\d+ \|/.test(line))
            .map((line) => ({ id: Number(line.split(' ')[0]), ok: /Endurance|Shipwrecks/.test(line) }))
        };
      }
      if (prompt.startsWith('No usable picture')) {
        return { scenes: [{ index: 0, entity: 'dark abyss', queries: ['dark abyss', 'abyss', 'dark water'] }] };
      }
      return { scenes: [{ index: 0, entity: 'Endurance shipwreck wooden hull detail', queries: ['Endurance shipwreck wooden hull detail', 'Endurance hull', 'Endurance'] }] };
    };
    const out = await generateFreeVisuals(
      { format: 'short' },
      script,
      mkdtempSync(path.join(tmpdir(), 'pic-')),
      { scenes: [{ index: 0 }] },
      { fetchImpl, complete, topic: 'The Wreck of the Endurance Found 107 Years Later' }
    );
    assert.equal(out.sceneLog[0].real, true);
    assert.equal(out.sources[0].id, 4);
    assert.equal(out.sceneLog[0].query.includes('abyss'), false);
  });
});

const jpegStill = () => sharp({ create: { width: 900, height: 1400, channels: 3, background: '#3a7' } }).jpeg().toBuffer();

function pixabayPhoto(id, tags) {
  return {
    id,
    tags,
    largeImageURL: `https://pixabay.example/${id}.jpg`,
    pageURL: `https://pixabay.com/photos/${id}`,
    user: 'Cam',
    imageWidth: 1200,
    imageHeight: 1800
  };
}

function commonsStill(id, title, categories) {
  return {
    pageid: id,
    title: `File:${title}.jpg`,
    imageinfo: [{
      url: `https://upload.wikimedia.org/${id}.jpg`,
      mime: 'image/jpeg',
      width: 1600,
      height: 1400,
      extmetadata: { LicenseShortName: { value: 'CC0' }, Categories: { value: categories }, ImageDescription: { value: title } }
    }]
  };
}

function approveFromPrompt(prompt, images, accept) {
  if (images) {
    return {
      answers: images.map(({ label }) => ({
        id: Number(label.match(/id (\d+)/)[1]),
        ok: accept(label)
      }))
    };
  }
      if (prompt.startsWith('You approve pictures')) {
        return {
          answers: prompt.split('\n').filter((line) => /^\d+ \|/.test(line)).map((line) => ({
            id: Number(line.split(' ')[0]),
            ok: accept(line)
          }))
        };
      }
  return null;
}

describe('rejected stock retry', () => {
  const saved = {
    pexels: process.env.PEXELS_API_KEY,
    pixabay: process.env.PIXABAY_API_KEY
  };

  it('Mary Had a Little Lamb still finds real flower and grass pictures after the first candidates are refused', async () => {
    process.env.PEXELS_API_KEY = 'pex';
    process.env.PIXABAY_API_KEY = 'pix';
    const jpeg = await jpegStill();
    let retrying = false;
    const fetchImpl = async (url) => {
      const text = decodeURIComponent(String(url)).replace(/\+/g, ' ').replace(/_/g, ' ');
      const photoHits = [];
      if (text.includes('pixabay.com/api/') && !text.includes('/videos')) {
        if (/\bflower\b/i.test(text)) {
          photoHits.push(pixabayPhoto(retrying ? 501 : 101, retrying ? 'garden flower petals' : 'flower market stall'));
        } else if (/\bgrass\b/i.test(text)) {
          photoHits.push(pixabayPhoto(retrying ? 502 : 102, retrying ? 'green grass lawn' : 'grass seed packets on a table'));
        } else if (/\blamb\b|\bsheep\b/i.test(text)) {
          photoHits.push(pixabayPhoto(201, 'white lamb in a meadow'));
        } else if (/\bmoon\b/i.test(text)) {
          photoHits.push(pixabayPhoto(202, 'moon in the night sky'));
        }
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          hits: photoHits,
          videos: [],
          results: [],
          collection: { items: [] },
          search: [],
          entities: {},
          query: { pages: {} }
        }),
        arrayBuffer: async () => new Uint8Array(await jpeg).buffer
      };
    };
    const scenes = [
      { narration: 'Mary had a little lamb.', visual: 'white lamb', speechDuration: 3 },
      { narration: 'A flower grows beside the path.', visual: 'flower', speechDuration: 3 },
      { narration: 'The lamb follows Mary.', visual: 'lamb', speechDuration: 3 },
      { narration: 'Green grass covers the garden.', visual: 'green grass', speechDuration: 3 },
      { narration: 'The lamb waits by the gate.', visual: 'lamb', speechDuration: 3 },
      { narration: 'Soft wool shines in the sun.', visual: 'lamb', speechDuration: 3 },
      { narration: 'Mary smiles at the lamb.', visual: 'lamb', speechDuration: 3 },
      { narration: 'They walk on together.', visual: 'lamb', speechDuration: 3 },
      { narration: 'The moon comes out at bedtime.', visual: 'moon', speechDuration: 3 }
    ];
    const complete = async (prompt, { images } = {}) => {
      if (prompt.startsWith('No usable picture')) retrying = true;
      const judged = approveFromPrompt(prompt, images, (text) => {
        if (/flower market|grass seed/i.test(text)) return false;
        return /flower|grass|lamb|moon|garden|lawn|meadow/i.test(text);
      });
      if (judged) return judged;
      const retry = prompt.startsWith('No usable picture');
      return {
        scenes: scenes.map((scene, index) => {
          const entity = retry
            ? (index === 1 ? 'flower' : index === 3 ? 'grass' : scene.visual)
            : scene.visual;
          return { index, entity, queries: [entity, entity, `${entity} clipart`] };
        }).filter((row) => prompt.includes(`${row.index}.`))
      };
    };
    try {
      const out = await generateFreeVisuals(
        { format: 'short', madeForKids: true, contentStyle: 'babyLearning' },
        { scenes },
        mkdtempSync(path.join(tmpdir(), 'mary-')),
        { scenes: scenes.map((_, index) => ({ index })) },
        { fetchImpl, complete, topic: 'Mary Had a Little Lamb: Sunny Walk to School' }
      );
      assert.equal(out.sceneLog[1].real, true, 'flower scene should keep a real picture');
      assert.equal(out.sceneLog[3].real, true, 'grass scene should keep a real picture');
      assert.equal(out.sceneLog.filter((row) => row.real).length >= 8, true);
      const gate = assessGate({
        scenes: out.sceneLog.map((row) => ({ imagery: row.real ? 'real' : 'card', relevant: row.real })),
        audioSeconds: 32,
        videoSeconds: 32,
        maxVolumeDb: -12
      });
      assert.equal(gate.ok, true);
      assert.equal(gate.ratio >= 0.8, true);
    } finally {
      if (saved.pexels === undefined) delete process.env.PEXELS_API_KEY;
      else process.env.PEXELS_API_KEY = saved.pexels;
      if (saved.pixabay === undefined) delete process.env.PIXABAY_API_KEY;
      else process.env.PIXABAY_API_KEY = saved.pixabay;
    }
  });

  it('Taipei 101 still finds real damper pictures after generic retry subjects are refused', async () => {
    process.env.PEXELS_API_KEY = 'pex';
    process.env.PIXABAY_API_KEY = 'pix';
    const jpeg = await jpegStill();
    let retrying = false;
    const fetchImpl = async (url) => {
      const text = decodeURIComponent(String(url)).replace(/\+/g, ' ').replace(/_/g, ' ');
      const pages = {};
      const photoHits = [];
      const stamp = Math.abs([...text].reduce((sum, ch) => sum + ch.charCodeAt(0), 0)) % 50;
      if (text.includes('filetype:bitmap') || text.includes('categorymembers')) {
        if (/Taipei 101 skyscraper/i.test(text)) {
          pages[11] = commonsStill(11, 'Taipei 101 tower', 'Taipei 101');
        } else if (!retrying && /Taipei 101/i.test(text)) {
          pages[31] = commonsStill(31, 'Taipei 101 lobby interior', 'Taipei 101');
        } else if (retrying && /Taipei|damper/i.test(text)) {
          pages[40 + stamp] = commonsStill(40 + stamp, 'Taipei 101 tuned mass damper', 'Taipei 101');
        }
        if (retrying && /golden sphere|hydraulic piston|steel cable|pendulum/i.test(text) && !/Taipei|damper/i.test(text)) {
          pages[21] = commonsStill(21, 'Golden sphere Christmas ornament', 'Christmas decorations');
          pages[22] = commonsStill(22, 'Hydraulic piston on a forklift', 'Forklifts');
          pages[23] = commonsStill(23, 'Steel cable on a cargo ship', 'Ships');
        }
      }
      if (text.includes('pixabay.com/api/') && !text.includes('/videos')) {
        if (/Taipei 101 skyscraper/i.test(text)) photoHits.push(pixabayPhoto(11, 'Taipei 101 tower'));
        else if (!retrying && /Taipei 101/i.test(text)) photoHits.push(pixabayPhoto(31, 'Taipei 101 lobby interior'));
        if (retrying && /Taipei|tuned mass damper/i.test(text)) {
          photoHits.push(pixabayPhoto(80 + stamp, 'Taipei 101 tuned mass damper gold sphere hydraulic cable'));
        }
        if (retrying && /golden sphere|hydraulic piston|steel cable|pendulum/i.test(text) && !/Taipei/i.test(text)) {
          photoHits.push(pixabayPhoto(21, 'Golden sphere Christmas ornament'));
          photoHits.push(pixabayPhoto(22, 'Hydraulic piston on a forklift'));
          photoHits.push(pixabayPhoto(23, 'Steel cable on a cargo ship'));
        }
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          hits: photoHits,
          videos: [],
          results: [],
          collection: { items: [] },
          search: text.includes('wbsearchentities') ? [{ id: 'Q1', label: 'Taipei 101', description: 'skyscraper in Taipei' }] : [],
          entities: { Q1: { claims: { P373: [{ mainsnak: { datavalue: { value: 'Taipei 101' } } }] } } },
          query: { pages }
        }),
        arrayBuffer: async () => new Uint8Array(await jpeg).buffer
      };
    };
    const scenes = [
      { narration: 'Taipei 101 rises over the city.', visual: 'Taipei 101 skyscraper', speechDuration: 4 },
      { narration: 'A golden sphere hangs inside Taipei 101.', visual: 'Taipei 101 massive golden sphere hanging', speechDuration: 4 },
      { narration: 'The damper swings against the wind.', visual: 'Taipei 101 giant golden pendulum moving', speechDuration: 4 },
      { narration: 'Hydraulic cylinders steady the mass.', visual: 'Taipei 101 heavy duty hydraulic cylinders', speechDuration: 4 },
      { narration: 'Steel cables hold the sphere in place.', visual: 'Taipei 101 massive golden sphere glowing', speechDuration: 4 }
    ];
    const first = [
      'Taipei 101 skyscraper',
      'Taipei 101 massive golden sphere hanging',
      'Taipei 101 giant golden pendulum moving',
      'Taipei 101 heavy duty hydraulic cylinders',
      'Taipei 101 massive golden sphere glowing'
    ];
    const simpler = ['Taipei 101', 'golden sphere', 'pendulum', 'hydraulic piston', 'steel cable'];
    const complete = async (prompt, { images } = {}) => {
      if (prompt.startsWith('No usable picture')) retrying = true;
      const judged = approveFromPrompt(prompt, images, (text) => {
        if (images) return true;
        if (/Christmas|forklift|cargo ship|ornament|lobby interior/i.test(text)) return false;
        if (/Taipei 101 tower/.test(text)) return true;
        return /Taipei 101|tuned mass damper/i.test(text);
      });
      if (judged) return judged;
      const retry = prompt.startsWith('No usable picture');
      return {
        scenes: scenes.map((_, index) => {
          const entity = retry ? simpler[index] : first[index];
          return { index, entity, queries: [entity, entity, entity] };
        }).filter((row) => prompt.includes(`${row.index}.`) || prompt.includes(`already tried:`))
      };
    };
    try {
      const out = await generateFreeVisuals(
        { format: 'short' },
        { scenes },
        mkdtempSync(path.join(tmpdir(), 'taipei-')),
        { scenes: scenes.map((_, index) => ({ index })) },
        { fetchImpl, complete, topic: 'The 660-Ton Ball That Steadies Taipei 101 in the Wind' }
      );
      const real = out.sceneLog.filter((row) => row.real).length;
      assert.equal(real >= 4, true, `expected at least 4 real scenes, got ${real}`);
      const gate = assessGate({
        scenes: scenes.map((_, index) => {
          const rows = out.sceneLog.filter((row) => row.scene === index);
          const ok = rows.some((row) => row.real);
          return { imagery: ok ? 'real' : 'card', relevant: ok };
        }),
        audioSeconds: 35,
        videoSeconds: 35,
        maxVolumeDb: -12
      });
      assert.equal(gate.ok, true);
    } finally {
      if (saved.pexels === undefined) delete process.env.PEXELS_API_KEY;
      else process.env.PEXELS_API_KEY = saved.pexels;
      if (saved.pixabay === undefined) delete process.env.PIXABAY_API_KEY;
      else process.env.PIXABAY_API_KEY = saved.pixabay;
    }
  });

  it('passport-stamp short finds real stand-in pictures after welcome-sign and stamp searches fail', async () => {
    process.env.PEXELS_API_KEY = 'pex';
    process.env.PIXABAY_API_KEY = 'pix';
    const jpeg = await jpegStill();
    let standIn = false;
    const fetchImpl = async (url) => {
      const text = decodeURIComponent(String(url)).replace(/\+/g, ' ').replace(/_/g, ' ');
      const pages = {};
      const photoHits = [];
      const stamp = Math.abs([...text].reduce((sum, ch) => sum + ch.charCodeAt(0), 0)) % 40;
      const addStill = (id, title, categories) => {
        pages[id] = commonsStill(id, title, categories);
        photoHits.push(pixabayPhoto(id, title));
      };
      if (/welcome sign|government stamp|city limit/i.test(text) && !standIn) {
        addStill(11, 'City limit sign locator map', 'Maps');
        addStill(12, 'Rubber stamp logo packaging', 'Logos');
      } else if (/passport|border crossing|airport/i.test(text)) {
        addStill(70 + stamp, /stamp/i.test(text) ? 'Passport control desk with stamp' : 'Airport passport control hall', 'Passports');
      } else if (/Schengen|highway|border/i.test(text)) {
        addStill(21, 'Schengen Area highway border crossing', 'Borders');
      } else if (/identification|identity card/i.test(text)) {
        addStill(31, 'Government identification card on a counter', 'Identity cards');
      } else if (/computer|monitor|security/i.test(text)) {
        addStill(41, 'Border security computer monitor', 'Computers');
      } else if (/European passport|passport/i.test(text)) {
        addStill(51, 'European passport', 'Passports');
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          hits: photoHits,
          videos: [],
          results: [],
          collection: { items: [] },
          search: [],
          entities: {},
          query: { pages }
        }),
        arrayBuffer: async () => new Uint8Array(await jpeg).buffer
      };
    };
    const scenes = [
      { narration: 'Five countries skip the passport stamp.', visual: 'European passport', speechDuration: 4 },
      { narration: 'The Schengen Area highway has no booth.', visual: 'Schengen Area highway border crossing', speechDuration: 4 },
      { narration: 'A welcome sign is not the border check.', visual: 'international welcome sign country road', speechDuration: 4 },
      { narration: 'Officers still read an identity card.', visual: 'government identification card metallic counter', speechDuration: 4 },
      { narration: 'The old ink stamp is gone.', visual: 'official government stamp wooden desk', speechDuration: 4 },
      { narration: 'A computer now records the crossing.', visual: 'border security computer monitor data', speechDuration: 4 }
    ];
    const first = [
      'European passport',
      'Schengen Area highway border crossing',
      'international welcome sign country road',
      'government identification card metallic counter',
      'official government stamp wooden desk',
      'border security computer monitor data'
    ];
    const complete = async (prompt, { images } = {}) => {
      if (prompt.startsWith('These scenes still have no approved picture')) standIn = true;
      const judged = approveFromPrompt(prompt, images, (text) => {
        if (/locator map|logo packaging|Maps|Logos/i.test(text)) return false;
        return /passport|border|Schengen|identity|identification|computer|monitor|airport/i.test(text);
      });
      if (judged) return judged;
      const retry = prompt.startsWith('No usable picture');
      const replacing = prompt.startsWith('These scenes still have no approved picture');
      return {
        scenes: scenes.map((_, index) => {
          let entity = first[index];
          if (replacing && (index === 2 || index === 4)) entity = index === 2 ? 'passport control' : 'passport stamp';
          else if (retry && index === 2) entity = 'international welcome sign';
          else if (retry && index === 4) entity = 'official government stamp';
          return { index, entity, queries: [entity, entity, entity] };
        }).filter((row) => prompt.includes(`${row.index}.`) || prompt.includes('already tried:'))
      };
    };
    try {
      const out = await generateFreeVisuals(
        { format: 'short' },
        { scenes },
        mkdtempSync(path.join(tmpdir(), 'passport-')),
        { scenes: scenes.map((_, index) => ({ index })) },
        { fetchImpl, complete, topic: '5 Countries You Can Visit Without a Passport Stamp' }
      );
      assert.equal(out.sceneLog[2].real, true, 'welcome-sign scene should keep a real stand-in picture');
      assert.equal(out.sceneLog[4].real, true, 'stamp scene should keep a real stand-in picture');
      const real = scenes.map((_, index) => out.sceneLog.filter((row) => row.scene === index).some((row) => row.real));
      assert.equal(real.filter(Boolean).length >= 5, true, `expected at least 5 real scenes, got ${real.filter(Boolean).length}`);
      const gate = assessGate({
        scenes: real.map((ok) => ({ imagery: ok ? 'real' : 'card', relevant: ok })),
        audioSeconds: 28,
        videoSeconds: 28,
        maxVolumeDb: -12
      });
      assert.equal(gate.ok, true);
      const refused = assessGate({
        scenes: [...real.map((ok) => ({ imagery: ok ? 'real' : 'card', relevant: ok })).slice(0, 4), { imagery: 'card', relevant: false }, { imagery: 'card', relevant: false }],
        audioSeconds: 28,
        videoSeconds: 28,
        maxVolumeDb: -12
      });
      assert.equal(refused.ok, false);
      assert.match(refused.reasons.join(' '), /under 80%/);
    } finally {
      if (saved.pexels === undefined) delete process.env.PEXELS_API_KEY;
      else process.env.PEXELS_API_KEY = saved.pexels;
      if (saved.pixabay === undefined) delete process.env.PIXABAY_API_KEY;
      else process.env.PIXABAY_API_KEY = saved.pixabay;
    }
  });
});
