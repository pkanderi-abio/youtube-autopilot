import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { factBatches, factCheckPackage, readVerdict, scrubVisualNames, MAX_CHECKS } from '../src/steps/fact-check.js';
import { expandNote } from '../src/steps/2-script.js';

const channel = { name: 'History', niche: 'history', format: 'long', longLimits: { minWords: 100 } };
// 10 words per scene
const makeScript = (n) => ({ scenes: Array.from({ length: n }, (_, i) => ({ narration: `Line${i} has ten words in it for the word floor.`, visual: `view ${i}` })) });
const makeSeo = () => ({ title: 'Title', description: 'Description' });
const dispute = (index, narration) => ({
  ok: false,
  problems: [{ scene: index, problem: 'invented' }],
  scenes: narration ? [{ index, narration }] : []
});

// Plays back one reply per call and records the prompts.
function fakeModel(replies) {
  const prompts = [];
  const complete = async (prompt) => {
    prompts.push(prompt);
    return replies[prompts.length - 1] ?? { ok: true };
  };
  return { prompts, complete };
}

describe('factCheckPackage', () => {
  it('covers every scene once in batches', () => {
    const all = Array.from({ length: 55 }, (_, i) => i);
    assert.equal(factBatches(all).length, 2);
    assert.deepEqual(factBatches(all).flat(), all);
    assert.deepEqual(factBatches([]), [[]]);
  });

  it('re-checks only the edited scene; scenes that passed stay passed', async () => {
    const model = fakeModel([{ ok: true }, dispute(40, 'First fix.'), { ok: true }]);
    const { script } = await factCheckPackage(channel, makeScript(55), makeSeo(), { complete: model.complete });
    assert.equal(model.prompts.length, 3);
    assert.match(model.prompts[2], /40\. First fix\./);
    assert.doesNotMatch(model.prompts[2], /Line39 |Line41 |Description:/);
    assert.equal(script.scenes.length, 55);
    assert.match(script.narration, /First fix/);
  });

  it('cuts a scene still disputed at the last check and never ships its unverified edit', async () => {
    const model = fakeModel([dispute(5, 'Fix A.'), dispute(5, 'Fix B.'), dispute(5, 'Fix C.')]);
    const { script } = await factCheckPackage(channel, makeScript(20), makeSeo(), { complete: model.complete });
    assert.equal(model.prompts.length, MAX_CHECKS);
    assert.equal(script.scenes.length, 19);
    assert.doesNotMatch(script.narration, /Fix|Line5 /);
  });

  it('aborts when a cut can not fix it', async () => {
    const run = (reply, n = 20) => factCheckPackage(channel, makeScript(n), makeSeo(), { complete: fakeModel(Array(MAX_CHECKS).fill(reply)).complete });
    await assert.rejects(run(dispute(0)), /opening scene/);
    await assert.rejects(run({ ok: false, problems: [{ scene: 'title', problem: 'false' }] }), /title or description/);
    await assert.rejects(run(dispute(5), 9), /words/);
    await assert.rejects(run({}), /title or description/);
  });

  it('does not treat an echoed or reworded title as a dispute at the last check', async () => {
    const run = (extra, seo = makeSeo()) => factCheckPackage(channel, makeScript(20), seo, {
      complete: fakeModel(Array(MAX_CHECKS).fill({ ...dispute(5), ...extra })).complete
    });
    const echoed = await run({ title: 'Title', description: 'Description' });
    assert.equal(echoed.script.scenes.length, 19);

    let n = 0;
    const reword = await factCheckPackage(channel, makeScript(20), makeSeo(), {
      complete: async () => ({ ...dispute(5), title: `Title ${'reworded '.repeat(++n)}` })
    });
    assert.equal(reword.seo.title, 'Title reworded reworded');

    n = 0;
    await assert.rejects(factCheckPackage(channel, makeScript(20), makeSeo(), {
      complete: async () => ({ ...dispute(5), title: `Built in ${++n}00 AD` })
    }), /title or description/);
  });

  it('places text complaints on their scenes and keeps the batch open for one it can not place', () => {
    const part = { indices: [6, 27, 29, 41, 42, 46], meta: false };
    const read = (...problems) => [...readVerdict({ ok: false, problems }, part).scenes];
    assert.deepEqual(read('Scene 27 is too specific. Scene 29 should be hedged.'), [27, 29]);
    assert.deepEqual(read('Invented names used in scenes 41, 42, and 46.'), [41, 42, 46]);
    assert.deepEqual(read('Something is wrong.'), part.indices);
  });

  it('ignores edits to scenes or titles it was not asked about', async () => {
    const model = fakeModel([{ ok: true }, { ...dispute(40, 'Fixed.'), title: 'Hijacked', scenes: [{ index: 40, narration: 'Fixed.' }, { index: 1, narration: 'Wrong scene.' }] }]);
    const { script, seo } = await factCheckPackage(channel, makeScript(55), makeSeo(), { complete: model.complete });
    assert.equal(seo.title, 'Title');
    assert.match(script.scenes[1].narration, /^Line1 /);
  });

  it('tells the checker the owner-verified fact', async () => {
    const model = fakeModel([]);
    await factCheckPackage(channel, makeScript(5), makeSeo(), { knownFact: 'A 2023 MIT study.', complete: model.complete });
    assert.match(model.prompts[0], /Verified by the channel owner.*A 2023 MIT study\./);
  });
});

describe('short section retry', () => {
  it('hands the draft and its word count back, and adds nothing on the first attempt', () => {
    assert.equal(expandNote([], 150), '');
    const note = expandNote([{ narration: 'Romans mixed lime with ash.' }], 150);
    assert.match(note, /only 5 words, at least 145 too few/);
    assert.match(note, /Romans mixed lime with ash/);
  });
});

describe('scrubVisualNames', () => {
  const names = (narration, visuals, style) => {
    const script = { visualBible: 'Dr. Elena Marquez in field gear', scenes: visuals.map((visual) => ({ narration, visual })) };
    scrubVisualNames({ contentStyle: style }, script);
    return [script.visualBible, ...script.scenes.map((s) => s.visual)].join(' | ');
  };

  it('removes an invented expert everywhere, with or without the title', () => {
    const out = names('Researchers study the wall.', ['Shot of Dr. Elena Marquez kneeling', 'Wall examined by Elena Marquez in Ostia', 'Prof. Luca Bianchi at a bench']);
    assert.equal(out, 'a researcher in field gear | Shot of a researcher kneeling | Wall examined by a researcher in Ostia | a researcher at a bench');
  });

  it('keeps a historical figure the narration names, places, and nursery characters', () => {
    const kept = names('John Snow maps the outbreak.', ['Dr. John Snow on Broad Street', 'The Pantheon in Rome']);
    assert.match(kept, /Dr\. John Snow on Broad Street \| The Pantheon in Rome/);
    assert.match(names('', ['Doctor Foster in the rain'], 'babyLearning'), /Doctor Foster/);
  });

  it('runs on a script that passes the fact check', async () => {
    const script = makeScript(3);
    script.scenes[1].visual = 'Dr. Elena Marquez in a lab';
    const out = await factCheckPackage(channel, script, makeSeo(), { complete: fakeModel([]).complete });
    assert.equal(out.script.scenes[1].visual, 'a researcher in a lab');
  });
});
