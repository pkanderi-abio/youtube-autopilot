import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import sharp from 'sharp';
import { generateFreeVisuals, reusablePicture } from '../src/lib/freeVisuals.js';
import { judgeRelevance } from '../src/lib/relevance.js';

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
});
