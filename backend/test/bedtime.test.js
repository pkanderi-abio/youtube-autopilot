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

function longDraft() {
  return {
    ...pilot,
    scenes: Array.from({ length: 30 }, (_, i) => ({
      ...pilot.scenes[i % 10],
      narration: 'Practice scene ' + (i + 1) + '. ' + pilot.scenes[i % 10].narration
    }))
  };
}

function withRecoverableCodes(draft) {
  return {
    ...draft,
    scenes: draft.scenes.map((scene, i) => ({
      ...scene,
      place: i === 0 ? ' Bedroom ' : i === 1 ? 'Night Sky' : scene.place,
      cast: i === 2 ? 'bella' : i === 3 ? 'Pip and Bella' : i === 4 ? [{ who: 'Dot' }] : scene.cast.map((who) => who.toUpperCase()),
      prop: i === 5 ? 'teddy bear' : i === 6 ? 'Story Book' : scene.prop,
      mood: i === 7 ? ' Happy ' : i === 8 ? 'tired' : scene.mood
    }))
  };
}

function withGarden(draft) {
  return {
    ...draft,
    scenes: draft.scenes.map((scene, i) => (i === 2 ? { ...scene, place: 'garden' } : scene))
  };
}

function assertSupportedCartoon(script) {
  for (const scene of script.scenes) {
    const spec = normalizeCartoon(scene.cartoon);
    assert.equal(spec.place, scene.cartoon.place);
    assert.equal(spec.prop, scene.cartoon.prop);
    assert.deepEqual(spec.cast.map((member) => member.who), scene.cartoon.cast.map((member) => member.who));
    assert.ok(spec.cast.every((member) => ['happy', 'sleepy', 'surprised'].includes(member.mood)));
  }
}

for (const long of [false, true]) {
  const format = long ? 'long' : 'short';
  const good = () => (long ? longDraft() : structuredClone(pilot));

  test(`bedtime ${format} recovers harmless illustration-code mistakes`, () => {
    const script = readStory(withRecoverableCodes(good()), long);
    assert.equal(script.scenes[0].cartoon.place, 'bedroom');
    assert.equal(script.scenes[1].cartoon.place, 'night');
    assert.deepEqual(script.scenes[2].cartoon.cast.map((member) => member.who), ['bella']);
    assert.deepEqual(script.scenes[3].cartoon.cast.map((member) => member.who), ['pip', 'bella']);
    assert.deepEqual(script.scenes[4].cartoon.cast.map((member) => member.who), ['dot']);
    assert.equal(script.scenes[5].cartoon.prop, 'none');
    assert.equal(script.scenes[6].cartoon.prop, 'book');
    assert.equal(script.scenes[7].cartoon.cast[0].mood, 'happy');
    assert.equal(script.scenes[8].cartoon.cast[0].mood, 'sleepy');
    assert.equal(script.scenes.at(-1).cartoon.cast[0].mood, 'sleepy');
    assertSupportedCartoon(script);
  });

  test(`bedtime ${format} retries an unrecoverable illustration with specific feedback`, async () => {
    const draft = good();
    let tries = 0;
    let retryPrompt = '';
    const script = await writeStory({ format }, { topic: draft.title }, async (prompt) => {
      tries += 1;
      if (prompt.startsWith('Repair only the failed scenes')) {
        retryPrompt = prompt;
        return {
          scenes: [{
            index: 2,
            narration: draft.scenes[2].narration,
            place: 'park',
            cast: draft.scenes[2].cast,
            prop: draft.scenes[2].prop,
            mood: draft.scenes[2].mood
          }]
        };
      }
      if (tries === 1) return withGarden(draft);
      retryPrompt = prompt;
      return draft;
    });
    assert.equal(tries, 2);
    assert.match(retryPrompt, /2\./);
    assert.match(retryPrompt, /garden/);
    assert.match(retryPrompt, /Places: bedroom, night, playroom, park, snow, beach, kitchen/);
    assert.equal(script.scenes.length, draft.scenes.length);
    assert.equal(script.scenes[2].cartoon.place, 'park');
    assertSupportedCartoon(script);
  });

  test(`bedtime ${format} fails persistently with a specific illustration error`, async () => {
    let drafts = 0;
    await assert.rejects(
      writeStory({ format }, { topic: pilot.title }, async (prompt) => {
        if (!prompt.startsWith('Repair only the failed scenes')) drafts += 1;
        return withGarden(good());
      }),
      /Invalid bedtime illustration in scene 3: place "garden" is not allowed \(allowed: bedroom, night, playroom, park, snow, beach, kitchen\)/
    );
    assert.equal(drafts, 4);
    assert.throws(
      () => readStory({
        ...good(),
        scenes: good().scenes.map((scene, i) => (i === 0 ? { ...scene, cast: ['teddy'] } : scene))
      }, long),
      /scene 1: cast \["teddy"\] is not allowed \(allowed: 1-2 of bella, pip, dot\)/
    );
  });
}

test('bedtime recovers a three-friend scene and a thoughtful mood from The Thank You Star', () => {
  const draft = longDraft();
  draft.scenes[24] = { ...draft.scenes[24], cast: ['pip', 'bella', 'dot'], narration: 'Pip, Bella, and Dot held the thank-you star together.' };
  draft.scenes[3] = { ...draft.scenes[3], mood: 'thoughtful' };
  const script = readStory(draft, true);
  assert.deepEqual(script.scenes[24].cartoon.cast.map((member) => member.who), ['pip', 'bella']);
  assert.equal(script.scenes[3].cartoon.cast[0].mood, 'happy');
  assertSupportedCartoon(script);
});

test('bedtime repairs one empty or repeated scene without discarding the rest of a long story', async () => {
  const draft = longDraft();
  draft.scenes[8] = { ...draft.scenes[8], narration: draft.scenes[7].narration };
  let repairs = 0;
  const script = await writeStory({ format: 'long' }, { topic: 'The Thank You Star' }, async (prompt) => {
    if (prompt.startsWith('Repair only the failed scenes')) {
      repairs += 1;
      assert.match(prompt, /8\./);
      return {
        scenes: [{
          index: 8,
          narration: 'Dot passed the yellow star to Bella and whispered thank you.',
          place: 'bedroom',
          cast: ['dot', 'bella'],
          prop: 'star',
          mood: 'happy'
        }]
      };
    }
    return draft;
  });
  assert.equal(repairs, 1);
  assert.equal(script.scenes.length, 30);
  assert.equal(script.scenes[8].narration, 'Dot passed the yellow star to Bella and whispered thank you.');
  assert.equal(new Set(script.scenes.map((scene) => scene.narration.toLowerCase())).size, 30);
});

test('bedtime still refuses a story that stays empty or repetitive after scene repair', async () => {
  const draft = longDraft();
  draft.scenes[4] = { ...draft.scenes[4], narration: '' };
  await assert.rejects(
    writeStory({ format: 'long' }, { topic: 'The Thank You Star' }, async () => draft),
    /Empty or repeated scene/
  );
});

test('bedtime quality and safety checks stay strict after illustration recovery', () => {
  const recovered = withRecoverableCodes(pilot);
  assert.throws(() => readStory({ ...recovered, scenes: [...recovered.scenes, recovered.scenes[0]] }, false), /repeated/);
  assert.throws(() => readStory({ ...recovered, summary: 'Subscribe now' }, false), /promotion/);
  assert.throws(() => readStory({ ...recovered, scenes: recovered.scenes.slice(0, 5) }, false), /storyboard/);
  assert.throws(() => readStory({
    ...pilot,
    scenes: pilot.scenes.map((scene, i) => ({ ...scene, narration: 'Hi ' + (i + 1) + '.' }))
  }, false), /length/);
});

test('bedtime cartoonSvg adds moonlit wash', () => {
  const spec = normalizeCartoon(pilot.scenes[0].cartoon);
  spec.bedtime = true;
  const svg = cartoonSvg(spec, { width: 1920, height: 1080 });
  assert.match(svg, /#18204b/);
  assert.doesNotMatch(svg, /NaN|undefined/);
});
