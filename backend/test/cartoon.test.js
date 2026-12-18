import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cartoonSvg, normalizeCartoon, CAST, PLACES, PROPS, MOODS } from '../src/lib/cartoon.js';
import { resolveNurseryAudio } from '../src/lib/nurseryAudio.js';

test('cartoon spec: made-up values fall back instead of failing', () => {
  const spec = normalizeCartoon({ place: 'castle', cast: [{ who: 'wizard' }, { who: 'Dot', mood: 'giggly' }], prop: 'sword', count: 42, caption: 'Oh no! 🦷 <b>' });
  assert.equal(spec.place, 'playroom');
  assert.deepEqual(spec.cast, [{ who: 'dot', mood: 'happy' }]);
  assert.equal(spec.prop, 'none');
  assert.equal(spec.count, 0, 'no prop means nothing to count');
  assert.equal(spec.caption, 'Oh no! b');
});

test('cartoon spec: keeps the previous scene when the model gives nothing', () => {
  const first = normalizeCartoon({ place: 'bathroom', cast: [{ who: 'pip', mood: 'sad' }], prop: 'soap', count: 3 });
  const next = normalizeCartoon(null, first);
  assert.equal(next.place, 'bathroom');
  assert.deepEqual(next.cast, [{ who: 'pip', mood: 'sad' }]);
  assert.equal(first.count, 3);
  assert.equal(normalizeCartoon({ prop: 'apple', count: 99 }).count, 10);
});

test('cartoon svg: every place, character, mood and prop draws', () => {
  for (const place of PLACES) {
    for (const [i, who] of Object.keys(CAST).entries()) {
      const spec = normalizeCartoon({ place, cast: [{ who, mood: MOODS[i % MOODS.length] }], prop: PROPS[(i + 1) % PROPS.length], count: i, caption: "Pip's turn!" });
      for (const size of [{ width: 1080, height: 1920 }, { width: 1920, height: 1080 }]) {
        const svg = cartoonSvg(spec, size);
        assert.match(svg, /^<svg /);
        assert.doesNotMatch(svg, /NaN|undefined/);
        assert.match(svg, /Pip's turn!/);
      }
    }
  }
});

test('channel2 uses freeVisuals illustrations and topicPool items resolve to nursery audio', async () => {
  const { channels } = JSON.parse(readFileSync(new URL('../config/channels.json', import.meta.url), 'utf8'));
  const kids = channels.find((c) => c.id === 'channel2');
  assert.notEqual(kids.visualStyle, 'cartoon');
  assert.ok(kids.topicPool.length >= 20);
  for (const item of kids.topicPool) {
    const resolved = await resolveNurseryAudio(item.audio || item.topic);
    assert.ok(resolved, `missing nursery audio for "${item.topic}" (${item.audio})`);
  }
});
