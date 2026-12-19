import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { entityFromScene, fallbackQueries, KEYWORD_BATCH, mainSubject, salvageKeywordRows, stockQueries, stripCamera } from '../src/lib/freeVisuals.js';
import { getJson, normalizeCommons } from '../src/lib/stock.js';

const channel = { contentStyle: 'facts' };
const script = {
  scenes: [
    { narration: 'In the village of Baarle, a border splits homes.', visual: 'Wide shot of a narrow European street in Baarle' },
    { narration: 'Houses in Baarle sit in two countries.', visual: 'Close-up of a house wall where a thin painted line runs' }
  ]
};
const planFor = (s) => ({ scenes: s.scenes.map((_, index) => ({ index })) });
const row = (index) => ({ index, entity: 'Baarle-Nassau', queries: ['Baarle-Nassau border', 'Baarle-Nassau street', 'Baarle-Nassau'] });

describe('search terms', () => {
  it('drops an opening camera direction and nothing else', () => {
    assert.equal(stripCamera('Wide shot of a narrow street'), 'narrow street');
    assert.equal(stripCamera('Close‑up of cracked concrete'), 'cracked concrete');
    assert.equal(stripCamera('Low-angle view of the Pantheon dome'), 'Pantheon dome');
    assert.equal(stripCamera('Medium shot, overhead angle, police car'), 'police car');
    assert.equal(stripCamera('High bridge over a gorge'), 'High bridge over a gorge');
    assert.equal(stripCamera(''), '');
  });

  it('falls back to the real subject, not the camera', async () => {
    assert.equal(mainSubject(script), 'Baarle');
    const rows = await stockQueries(channel, script, planFor(script), { mock: false, complete: async () => { throw new Error('down'); } });
    assert.equal(rows[0].entity, 'Baarle');
    assert.equal(rows[1].entity, 'Baarle');
    assert.doesNotMatch(JSON.stringify(rows), /shot|close|wide/i);
    assert.equal(entityFromScene({ visual: 'Wide shot of the Falkirk Wheel' }), 'Falkirk Wheel');
    assert.ok(fallbackQueries({ visual: 'Overhead shot of a tiled floor' }, false).includes('tiled floor'));
  });

  it('keeps the good rows of a malformed reply and asks again only for the rest', async () => {
    const raw = `{"scenes":[${JSON.stringify(row(0))}]}, {"index": 1, "entity": "Baa`;
    assert.equal(salvageKeywordRows(raw).length, 1);
    const prompts = [];
    const complete = async (prompt) => {
      prompts.push(prompt);
      if (prompts.length === 1) throw Object.assign(new SyntaxError('Unexpected non-whitespace'), { raw });
      return { scenes: [row(1)] };
    };
    const rows = await stockQueries(channel, script, planFor(script), { mock: false, complete });
    assert.deepEqual(rows.map((r) => r.entity), ['Baarle-Nassau', 'Baarle-Nassau']);
    assert.equal(prompts.length, 2);
    assert.doesNotMatch(prompts[1], /^0\. /m);
  });

  it('asks in batches for a long video and stops when the daily quota is gone', async () => {
    const long = { scenes: Array.from({ length: 54 }, (_, i) => ({ narration: `Line ${i}.`, visual: 'old wall' })) };
    let calls = 0;
    await stockQueries(channel, long, planFor(long), {
      mock: false,
      complete: async (prompt) => { calls += 1; return { scenes: [...prompt.matchAll(/^(\d+)\. /gm)].map((m) => row(Number(m[1]))) }; }
    });
    assert.equal(calls, Math.ceil(54 / KEYWORD_BATCH));
    calls = 0;
    await stockQueries(channel, long, planFor(long), {
      mock: false, complete: async () => { calls += 1; throw Object.assign(new Error('per day'), { credit: true }); }
    });
    assert.equal(calls, 1);
  });

  it('searches the concrete kids subject when every model is out of quota', async () => {
    const kids = { contentStyle: 'babyLearning', madeForKids: true };
    const script = {
      scenes: [
        { narration: 'Hot cross buns, one a penny.', visual: 'Hot cross buns on a plate' },
        { narration: 'Give them to your sons.', visual: 'A child sleeping' }
      ]
    };
    const topic = 'Hot Cross Buns: Fresh Warm Bakery Treats';
    const down = await stockQueries(kids, script, planFor(script), {
      mock: false,
      topic,
      complete: async () => { throw Object.assign(new Error('per day'), { credit: true }); }
    });
    assert.deepEqual(down.map((row) => row.entity), ['buns', 'buns']);
    assert.equal(down[0].queries[0], 'buns');
    assert.doesNotMatch(down.map((row) => row.queries.join(' ')).join(' '), /\b(hot|sweet|yummy|sleeping|son|sons)\b/);

    const adjective = await stockQueries(kids, script, planFor(script), {
      mock: false,
      topic,
      complete: async () => ({
        scenes: [
          { index: 0, entity: 'hot', queries: ['hot', 'hot clipart'] },
          { index: 1, entity: 'sweet', queries: ['sweet', 'yummy', 'penny'] }
        ]
      })
    });
    assert.deepEqual(adjective.map((row) => row.entity), ['buns', 'buns']);
    assert.deepEqual(adjective[0].queries, ['buns', 'buns clipart']);
    assert.equal(adjective[1].queries[0], 'buns');
  });
});

describe('stock requests', () => {
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const limited = (after) => ({ ok: false, status: 429, headers: { get: () => after } });

  it('asks each search once per run', async () => {
    let calls = 0;
    const fetchImpl = async () => { calls += 1; return ok({ n: calls }); };
    await getJson('https://a.test/?q=x', {}, fetchImpl);
    assert.deepEqual(await getJson('https://a.test/?q=x', {}, fetchImpl), { n: 1 });
    assert.equal(calls, 1);
  });

  it('leaves a refusing site alone but keeps using the others', async () => {
    const hosts = [];
    const fetchImpl = async (url) => {
      const { host } = new URL(url);
      hosts.push(host);
      return host === 'full.test' ? limited(null) : ok({});
    };
    await assert.rejects(getJson('https://full.test/?q=1', {}, fetchImpl), (error) => error.paused);
    await assert.rejects(getJson('https://full.test/?q=2', {}, fetchImpl), (error) => error.paused);
    await getJson('https://free.test/?q=1', {}, fetchImpl);
    assert.deepEqual(hosts, ['full.test', 'free.test']);
  });

  it('waits out a short Retry-After', async () => {
    const replies = [limited('3'), ok({ fine: true })];
    const waits = [];
    const out = await getJson('https://b.test/?q=1', {}, async () => replies.shift(), { sleepFn: async (ms) => waits.push(ms) });
    assert.deepEqual([out, waits], [{ fine: true }, [3000]]);
  });
});

describe('commons files', () => {
  it('drops audio recordings, whose thumbnail is only a file icon', () => {
    const page = (pageid, info) => ({ pageid, title: `File:Baarle ${pageid}`, imageinfo: [{ thumburl: 'https://c.test/thumb.png', thumbwidth: 1200, thumbheight: 1200, extmetadata: { LicenseShortName: { value: 'CC BY-SA 4.0' } }, ...info }] });
    const hits = normalizeCommons({ query: { pages: {
      1: page(1, { mime: 'application/ogg', width: 0, height: 0, url: 'https://c.test/a.ogg' }),
      2: page(2, { mime: 'audio/mpeg', width: 0, height: 0, url: 'https://c.test/a.mp3' }),
      3: page(3, { mime: 'image/jpeg', width: 4000, height: 3000, url: 'https://c.test/a.jpg' })
    } } });
    assert.deepEqual(hits.map((hit) => hit.id), [3]);
  });
});
