import test from 'node:test';
import assert from 'node:assert/strict';
import { readStory, pilot, reviewStory, writeStory, storySeo } from '../src/lib/bedtime.js';
import { cartoonSvg, normalizeCartoon } from '../src/lib/cartoon.js';
import { planEdit } from '../src/lib/editPlan.js';
import { loadChannel } from '../src/run-pipeline.js';
import { factCheckPackage } from '../src/steps/fact-check.js';

test('channel2 bedtime keeps story order, leaves a final pause, and rejects a failed review', async () => {
  const channel = await loadChannel('channel2', 'short');
  assert.equal(channel.contentStyle, 'bedtime');
  assert.equal(channel.visualStyle, 'cartoon');
  const script = readStory(pilot, false);
  const plan = await planEdit(channel, script);
  assert.equal(plan.energy, 'calm');
  assert.deepEqual(plan.scenes.map((s) => s.index), script.scenes.map((_, i) => i));
  assert.equal(plan.scenes.at(-1).pauseSeconds, 2);
  const seo = storySeo(channel, script, { topic: 'The Night Before the Dentist' });
  assert.match(seo.title, /Bedtime Story/);
  assert.match(seo.title, /Dentist/);
  assert.match(seo.title, /#shorts$/);
  assert.ok(seo.tags.some((t) => /dentist/i.test(t)));
  assert.match(seo.description, /ages 3–6/);
  assert.ok(!seo.commentCta);
  await assert.rejects(factCheckPackage(channel, script, seo, { complete: async () => ({ ok: false }) }), /review failed/);
  assert.ok((await reviewStory(script, seo, async () => ({ ok: true }))).ok);
});

test('bedtime validator retries an invalid draft and blocks repeated scenes or promotional language', async () => {
  let tries = 0;
  const s = await writeStory({ format: 'short' }, { topic: pilot.title }, async () => (++tries === 1 ? {} : pilot));
  assert.equal(tries, 2);
  assert.equal(s.scenes.length, pilot.scenes.length);
  assert.throws(() => readStory({ ...pilot, scenes: [...pilot.scenes, pilot.scenes[0]] }, false), /repeated/);
  assert.throws(() => readStory({ ...pilot, summary: 'Subscribe now' }, false), /promotion/);
  assert.throws(() => readStory(pilot, true), /storyboard/);
});

test('bedtime cartoonSvg adds moonlit wash', () => {
  const spec = normalizeCartoon(pilot.scenes[0].cartoon);
  spec.bedtime = true;
  const svg = cartoonSvg(spec, { width: 1920, height: 1080 });
  assert.match(svg, /#18204b/);
  assert.doesNotMatch(svg, /NaN|undefined/);
});
