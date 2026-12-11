// One Grok Imagine clip per kept scene, image-to-video from that scene's
// still. A failed, timed-out, or moderated clip keeps the animated still.
// Insufficient credit fails the run. VIDEO_MODE=stills skips clips entirely.
import path from 'path';
import { readFile, writeFile } from 'fs/promises';
import { MOCK } from './llm.js';
import { XaiError, xaiVideo, clipRequestSeconds } from './xai.js';
import { probeDuration } from './ffmpeg.js';

export const DEFAULT_MAX_CLIPS = 40;
const MAX_STRETCH = 1.6;

export function videoMode() {
  const value = String(process.env.VIDEO_MODE || 'clips').toLowerCase();
  if (value === 'stills' || value === 'free') return value;
  return 'clips';
}

export function maxClips() {
  const raw = process.env.GROK_VIDEO_MAX_CLIPS;
  if (raw == null || raw === '') return DEFAULT_MAX_CLIPS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_MAX_CLIPS;
  return Math.floor(n);
}

// Playback order. Always keep the opening shot, then spread the rest so a
// lowered cap does not freeze only the ending.
export function selectClipIndexes(orderedIndexes, limit = maxClips()) {
  const ids = orderedIndexes.filter((id) => Number.isInteger(id));
  if (limit <= 0 || ids.length === 0) return [];
  if (ids.length <= limit) return ids;
  const picked = new Set([ids[0]]);
  const slots = limit - 1;
  for (let k = 1; k <= slots; k++) {
    picked.add(ids[Math.round((k * (ids.length - 1)) / slots)]);
  }
  for (const id of ids) {
    if (picked.size >= limit) break;
    picked.add(id);
  }
  return ids.filter((id) => picked.has(id));
}

export function sceneSeconds(script, item) {
  const scene = script.scenes[item.index];
  if (script.sung) return scene.duration || 0;
  return (scene.speechDuration || 0) + (item.pauseSeconds ?? 0.3);
}

// Slow the clip up to 1.6×, then loop it, so the picture lasts exactly as
// long as the narration. Stretch 1 and one copy means "trim to the scene".
export function fitClip(clipSeconds, sceneSeconds) {
  const clip = Math.max(0.1, Number(clipSeconds) || 0.1);
  const scene = Math.max(0.1, Number(sceneSeconds) || 0.1);
  const stretch = Math.min(MAX_STRETCH, Math.max(1, scene / clip));
  const copies = Math.max(1, Math.ceil(scene / (clip * stretch) - 1e-6));
  return { stretch, copies };
}

const MOTION = 'Natural continuous motion of what is already in the frame. Realistic physics, no morphing, no text, no cut to a new shot.';

function motionPrompt(scene) {
  const visual = String(scene.visual || scene.prompt || '').replace(/\s+/g, ' ').slice(0, 400);
  return visual ? `${visual}. ${MOTION}` : MOTION;
}

async function mapLimit(items, limit, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i], i);
    }
  });
  await Promise.all(workers);
}

export async function attachMotionClips(channel, script, plan, {
  generate = xaiVideo,
  read = readFile,
  save
} = {}) {
  if (MOCK || videoMode() !== 'clips') return 0;
  const vertical = channel.format === 'short';
  const aspectRatio = vertical ? '9:16' : '16:9';
  const wanted = new Set(selectClipIndexes(plan.scenes.map((s) => s.index)));
  const jobs = plan.scenes.filter((item) => wanted.has(item.index));
  const limit = Math.max(1, Number(process.env.GROK_VIDEO_CONCURRENCY || 3));
  let made = 0;

  await mapLimit(jobs, limit, async (item) => {
    const scene = script.scenes[item.index];
    const seconds = sceneSeconds(script, item);
    try {
      const imageBuffer = await read(scene.image);
      const result = await generate({
        prompt: motionPrompt(scene),
        imageBuffer,
        duration: clipRequestSeconds(seconds),
        aspectRatio
      });
      if (save) {
        await save(scene, result, item);
      } else {
        const file = path.join(path.dirname(scene.image), `clip-${String(item.index).padStart(3, '0')}.mp4`);
        await writeFile(file, result.buffer);
        const duration = await probeDuration(file);
        if (duration < 0.4) throw new Error(`clip too short (${duration.toFixed(2)}s)`);
        scene.clip = { path: file, duration };
      }
      made += 1;
    } catch (error) {
      if (error instanceof XaiError && error.credit) throw error;
      console.warn(`[video] scene ${item.index} kept the still (${error.message})`);
    }
  });
  return made;
}
