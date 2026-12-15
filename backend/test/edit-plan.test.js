import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CAMERA_NAMES,
  cameraExprs,
  contextFor,
  fallbackEditPlan,
  resolveEditPlan
} from '../src/lib/editPlan.js';
import { readFileSync } from 'node:fs';
import { parseJsonLoose } from '../src/lib/llm.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function channel(overrides = {}) {
  return { format: 'short', captions: true, name: 'TeslaTravel', niche: 'facts', ...overrides };
}

function script(n, extras = {}) {
  return {
    ...extras,
    scenes: Array.from({ length: n }, (_, i) => ({
      narration: `Sentence ${i} about the topic with enough words to speak.`,
      visual: `moment ${i}`
    }))
  };
}

function validScene(index, overrides = {}) {
  return {
    index,
    camera: CAMERA_NAMES[index % CAMERA_NAMES.length],
    transition: 'cut',
    transitionSeconds: 0,
    captionWords: 3,
    pace: 1,
    pauseSeconds: 0.3,
    ...overrides
  };
}

describe('edit plan', () => {
  it('uses the historical cut when the model returns nothing usable', () => {
    const ctx = contextFor(channel(), script(8));
    const plan = fallbackEditPlan(ctx);
    assert.equal(plan.source, 'defaults');
    assert.deepEqual(plan.scenes.map((s) => s.index), [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(plan.scenes.map((s) => s.camera), CAMERA_NAMES.concat(CAMERA_NAMES.slice(0, 2)));
    assert.ok(plan.scenes.every((s) => s.transition === 'cut' && s.pauseSeconds === 0.3 && s.pace === 1 && s.captionWords === 3));

    for (const bad of [null, [], { energy: 'lift' }, { scenes: [{ index: 0 }] }]) {
      const resolved = resolveEditPlan(bad, ctx);
      assert.equal(resolved.source, 'defaults');
      assert.equal(resolved.plan.source, 'defaults');
      assert.equal(resolved.plan.scenes.length, 8);
    }
  });

  it('keeps a valid plan, clamps timings, and scales the music cue', () => {
    const ctx = contextFor(channel(), script(6));
    const raw = {
      energy: 'lift',
      scenes: [
        validScene(0, { transition: 'fade', transitionSeconds: 0.9, pace: 1.4, pauseSeconds: 0.05, captionWords: 1 }),
        validScene(2, { camera: 'pan-left' }),
        validScene(1, { camera: 'tilt-up' }),
        validScene(3),
        validScene(5, { transition: 'dip', transitionSeconds: 0.2, pauseSeconds: 0.4 })
      ]
    };
    const resolved = resolveEditPlan(raw, ctx);
    assert.equal(resolved.source, 'model');
    assert.deepEqual(resolved.plan.scenes.map((s) => s.index), [0, 2, 1, 3, 4, 5]);
    assert.equal(resolved.plan.scenes.find((scene) => scene.index === 4).camera, CAMERA_NAMES[4]);
    assert.equal(resolved.plan.scenes[0].transitionSeconds, 0.4);
    assert.equal(resolved.plan.scenes[0].captionWords, 2);
    assert.equal(resolved.plan.scenes[0].pauseSeconds, 0.12);
    assert.ok(resolved.plan.scenes[0].pace > 1);
    assert.equal(resolved.plan.scenes[1].camera, 'pan-left');
    assert.equal(resolved.plan.energy, 'lift');
  });

  it('fills omitted scenes and still rejects duplicates, unknown moves, and sung reordering', () => {
    const short = contextFor(channel(), script(8));
    const dropped = resolveEditPlan({
      energy: 'steady',
      scenes: [0, 1, 2, 4, 5, 6, 7].map((index) => validScene(index, index === 0 ? { camera: 'pan-left' } : {}))
    }, short);
    assert.equal(dropped.source, 'model');
    assert.deepEqual(dropped.plan.scenes.map((scene) => scene.index), [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(dropped.filled, [3]);
    assert.equal(dropped.plan.scenes[0].camera, 'pan-left');
    assert.equal(dropped.plan.scenes[3].camera, CAMERA_NAMES[3]);
    assert.equal(dropped.plan.scenes[3].transition, 'cut');

    const dup = resolveEditPlan({
      energy: 'steady',
      scenes: [validScene(0), validScene(0), validScene(7)]
    }, short);
    assert.match(dup.reason, /duplicate/);

    const camera = resolveEditPlan({
      energy: 'steady',
      scenes: [0, 1, 2, 3, 4, 5, 6, 7].map((index) => validScene(index, index === 3 ? { camera: 'whip-pan' } : {}))
    }, short);
    assert.match(camera.reason, /unknown camera/);

    const sung = contextFor(channel({ format: 'long', captions: false, contentStyle: 'babyLearning' }), script(4, { sung: true }));
    const reordered = resolveEditPlan({
      energy: 'calm',
      scenes: [0, 2, 1, 3].map((index) => validScene(index, { captionWords: 4 }))
    }, sung);
    assert.match(reordered.reason, /rhyme order/);
    assert.equal(sung.maxDrop, 0);
  });

  it('pace 1 matches the old zoompan expression', () => {
    const frames = 90;
    const [z, x, y] = cameraExprs('push-in', frames, 1);
    assert.equal(z, `1+0.18*(on/${frames})`);
    assert.equal(x, 'iw/2-(iw/zoom/2)');
    assert.equal(y, 'ih/2-(ih/zoom/2)');
    const [pulled] = cameraExprs('pull-out', frames, 1);
    assert.equal(pulled, `1.18-0.18*(on/${frames})`);
    const [faster] = cameraExprs('push-in', frames, 1.2);
    assert.match(faster, /min\(1\\,/);
  });

  it('does not burn captions into the render', () => {
    const src = readFileSync(new URL('../src/steps/6-render.js', import.meta.url), 'utf8');
    assert.doesNotMatch(src, /captions\.ass|ass=/);
  });

  it('repairs fenced JSON', () => {
    const parsed = parseJsonLoose('```json\n{"energy":"calm","scenes":[]}\n```');
    assert.equal(parsed.energy, 'calm');
  });
});

describe('offline pipeline guards', () => {
  it('mock edit planning does not call the model API', () => {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      const { planEdit } = await import('./src/lib/editPlan.js');
      const plan = await planEdit(
        { format: 'short', captions: true, name: 'T', niche: 'facts' },
        { scenes: Array.from({ length: 4 }, (_, i) => ({ narration: 'words '.repeat(8), visual: 'v' })) }
      );
      if (plan.source !== 'defaults' || plan.scenes.length !== 4) {
        console.error(JSON.stringify(plan));
        process.exit(2);
      }
    `], {
      cwd: root,
      env: { ...process.env, MOCK_AI: '1', GROQ_API_KEY: '' },
      encoding: 'utf8'
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  });

  it('a real run fails immediately when GROQ_API_KEY is missing', () => {
    const result = spawnSync(process.execPath, ['src/run-pipeline.js', 'channel1', 'short'], {
      cwd: root,
      env: { ...process.env, MOCK_AI: '', GROQ_API_KEY: '' },
      encoding: 'utf8'
    });
    assert.notEqual(result.status, 0);
    assert.match(`${result.stderr}\n${result.stdout}`, /GROQ_API_KEY is not set/);
    assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /\[1\/8]/);
  });
});
