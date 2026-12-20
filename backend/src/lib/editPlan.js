// The model decides the cut. The renderer only executes a plan that passes
// validation; anything else (missing fields, bad indexes, unknown camera)
// is thrown away and the historical deterministic cut is used instead.
// There is no second model to ask.
import { completeJSON, MOCK } from './llm.js';
import { LlmError } from './gemini.js';

export const CAMERA_NAMES = ['push-in', 'pull-out', 'pan-right', 'pan-left', 'tilt-up', 'push-off-centre'];
export const TRANSITIONS = ['cut', 'fade', 'dip'];

// Zoom/pan expressions. `p` is progress 0..1. `*PACE` is stripped so a pace
// of 1 reproduces the historical move exactly; other paces scale progress.
export const CAMERAS = {
  'push-in': ['1+0.18*PACE*p', 'iw/2-(iw/zoom/2)', 'ih/2-(ih/zoom/2)'],
  'pull-out': ['1.18-0.18*PACE*p', 'iw/2-(iw/zoom/2)', 'ih/2-(ih/zoom/2)'],
  'pan-right': ['1.15', '(iw-iw/zoom)*p', 'ih/2-(ih/zoom/2)'],
  'pan-left': ['1.15', '(iw-iw/zoom)*(1-p)', 'ih/2-(ih/zoom/2)'],
  'tilt-up': ['1.15', 'iw/2-(iw/zoom/2)', '(ih-ih/zoom)*(1-p)'],
  'push-off-centre': ['1+0.15*PACE*p', '(iw-iw/zoom)*0.3', '(ih-ih/zoom)*0.35']
};

// Whole-video music cue. There is no separate score to mix — nursery videos
// already play the sung recording — so the cue only scales camera energy.
const ENERGY = { calm: 0.9, steady: 1, lift: 1.12 };

const EDIT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['energy', 'scenes'],
  properties: {
    energy: { type: 'string', enum: ['calm', 'steady', 'lift'] },
    scenes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['index', 'camera', 'transition', 'transitionSeconds', 'pace', 'pauseSeconds'],
        properties: {
          index: { type: 'integer' },
          camera: { type: 'string', enum: CAMERA_NAMES },
          transition: { type: 'string', enum: TRANSITIONS },
          transitionSeconds: { type: 'number' },
          pace: { type: 'number' },
          pauseSeconds: { type: 'number' }
        }
      }
    }
  }
};

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

export function contextFor(channel, script) {
  return {
    sceneCount: script.scenes.length,
    sung: Boolean(script.sung),
    baby: channel.contentStyle === 'babyLearning'
  };
}

export function fallbackEditPlan(ctx) {
  return {
    source: 'defaults',
    energy: 'steady',
    scenes: Array.from({ length: ctx.sceneCount }, (_, index) => ({
      index,
      camera: CAMERA_NAMES[index % CAMERA_NAMES.length],
      transition: 'cut',
      transitionSeconds: 0,
      pace: 1,
      pauseSeconds: 0.3
    }))
  };
}

// Structural problems reject the whole plan. Numbers that are merely out of
// range are clamped, so a pace of 1.4 does not throw away an otherwise
// usable cut.
export function resolveEditPlan(raw, ctx) {
  const defaults = fallbackEditPlan(ctx);
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.scenes)) {
    return { source: 'defaults', plan: defaults, reason: 'plan was not an object with scenes' };
  }
  if (raw.energy != null && !Object.hasOwn(ENERGY, raw.energy)) {
    return { source: 'defaults', plan: defaults, reason: `unknown energy "${raw.energy}"` };
  }
  const energy = Object.hasOwn(ENERGY, raw.energy) ? raw.energy : 'steady';
  const energyScale = ENERGY[energy];
  const seen = new Set();
  const scenes = [];
  for (const scene of raw.scenes) {
    const index = Number(scene?.index);
    if (!Number.isInteger(index) || index < 0 || index >= ctx.sceneCount) {
      return { source: 'defaults', plan: defaults, reason: `scene index ${scene?.index} is out of range` };
    }
    if (seen.has(index)) return { source: 'defaults', plan: defaults, reason: `duplicate scene ${index}` };
    seen.add(index);
    if (!CAMERA_NAMES.includes(scene.camera)) {
      return { source: 'defaults', plan: defaults, reason: `unknown camera "${scene.camera}"` };
    }
    if (!TRANSITIONS.includes(scene.transition)) {
      return { source: 'defaults', plan: defaults, reason: `unknown transition "${scene.transition}"` };
    }
    const transitionSeconds = Number(scene.transitionSeconds);
    const pace = Number(scene.pace);
    const pauseSeconds = Number(scene.pauseSeconds);
    if (![transitionSeconds, pace, pauseSeconds].every(Number.isFinite)) {
      return { source: 'defaults', plan: defaults, reason: `scene ${index} has a non-numeric timing field` };
    }
    const transition = scene.transition;
    scenes.push({
      index,
      camera: scene.camera,
      transition,
      transitionSeconds: transition === 'cut' ? 0 : clamp(transitionSeconds, 0.12, 0.4),
      pace: clamp(pace * energyScale, 0.7, 1.35),
      pauseSeconds: clamp(pauseSeconds, 0.12, 0.5)
    });
  }
  if (scenes.length === 0) return { source: 'defaults', plan: defaults, reason: 'empty scene list' };
  if (ctx.sung && !scenes.every((s, i) => s.index === i)) {
    return { source: 'defaults', plan: defaults, reason: 'sung videos stay in rhyme order' };
  }
  const filled = [];
  for (let index = 0; index < ctx.sceneCount; index++) {
    if (seen.has(index)) continue;
    const fallback = defaults.scenes[index];
    const at = scenes.findIndex((scene) => scene.index > index);
    scenes.splice(at === -1 ? scenes.length : at, 0, fallback);
    filled.push(index);
  }
  return { source: 'model', plan: { source: 'model', energy, scenes, filled }, filled };
}

function sceneLine(scene, index) {
  const words = String(scene.narration || scene.caption || '').split(/\s+/).filter(Boolean).length;
  const text = String(scene.narration || scene.caption || scene.visual || '').replace(/\s+/g, ' ').slice(0, 180);
  return `${index}. ~${Math.max(1, words)} words, ~${Math.max(1.5, words / 2.6).toFixed(1)}s — ${text}`;
}

function editPrompt(channel, script, ctx) {
  const lines = script.scenes.map(sceneLine).join('\n');
  const selection = ctx.sung
    ? 'This video is a continuous sung nursery recording. Return every index in original order. Do not drop or reorder scenes.'
    : `Return every index from 0 through ${ctx.sceneCount - 1}. Do not drop or skip a scene.`;
  return `Edit this ${channel.format} video for "${channel.name}" (${channel.niche}).
${ctx.baby ? 'Audience is toddlers: gentle pacing, no harsh jumpiness.' : 'Audience is general: a strong opening, then a clean payoff.'}
Do not burn in captions or karaoke text. The picture has no subtitles.
${selection}

Scenes:
${lines}

Choose, for each scene you keep, in playback order:
- camera: one of ${CAMERA_NAMES.join(', ')}. Vary the move. Do not use the same camera more than twice in a row.
- transition: cut, fade, or dip. cut is the default. fade or dip only where the topic shifts. transitionSeconds is 0 for a cut, otherwise between 0.15 and 0.35.
- pace: camera energy from 0.85 to 1.15.
- pauseSeconds: silence after the line, from 0.15 to 0.45. Shorter after the opening line, a little longer before the last line. Send 0.3 for a sung video.

energy is the pacing/music cue for the whole video: calm, steady, or lift. It scales camera energy and pairs with the channel's background audio bed. A sung video already uses its recording; pick calm.

Return JSON with energy and scenes, in playback order.`;
}

export async function planEdit(channel, script) {
  const ctx = contextFor(channel, script);
  const defaults = fallbackEditPlan(ctx);
  if (channel.contentStyle === 'bedtime') {
    defaults.energy = 'calm';
    defaults.scenes.forEach((scene, i) => {
      scene.pauseSeconds = i === defaults.scenes.length - 1 ? 2 : i >= defaults.scenes.length - 3 ? 1.15 : 0.65;
      scene.pace = 0.8;
    });
    return defaults;
  }
  if (MOCK) return defaults;
  try {
    const raw = await completeJSON(editPrompt(channel, script, ctx), {
      system: 'You are the picture editor for this video. Reply with a single JSON object and nothing else.',
      maxTokens: 2500,
      schema: EDIT_SCHEMA
    });
    const resolved = resolveEditPlan(raw, ctx);
    if (resolved.source !== 'model') {
      console.warn(`[edit] model plan rejected (${resolved.reason}) - using deterministic defaults`);
      return resolved.plan;
    }
    if (resolved.filled?.length) {
      console.log(`[edit] filled missing scene ${resolved.filled.join(', ')} with the default shot`);
    }
    return resolved.plan;
  } catch (error) {
    // The daily limit should still fail the run. Anything else (schema rejected,
    // unreadable JSON, rate limit exhausted) keeps the deterministic cut.
    if (error instanceof LlmError && error.credit) throw error;
    console.warn(`[edit] model plan unusable (${error.message}) - using deterministic defaults`);
    return defaults;
  }
}

// Progress expression substituted for `p`. Pace 1 keeps the historical formula.
export function progressExpr(frames, pace) {
  const linear = `(on/${frames})`;
  if (pace === 1) return linear;
  return `min(1\\,${linear}*${pace.toFixed(3)})`;
}

export function cameraExprs(camera, frames, pace) {
  const template = CAMERAS[camera] || CAMERAS['push-in'];
  const p = progressExpr(frames, pace);
  return template.map((expr) => expr.replaceAll('*PACE', '').replaceAll('p', p));
}
