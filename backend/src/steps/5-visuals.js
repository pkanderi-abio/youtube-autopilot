// Step 5 - one generated still per scene the edit plan kept, in the
// channel's fixed `artStyle`, with the script's visualBible repeated so
// characters stay consistent. Each still is then animated with Grok Imagine
// (image-to-video). A clip that fails keeps the camera move on that still.
import path from 'path';
import { writeFile } from 'fs/promises';
import { generateSceneImage } from '../lib/images.js';
import { attachMotionClips, videoMode } from '../lib/videoClips.js';
import { generateFreeVisuals } from '../lib/freeVisuals.js';

const CONCURRENCY = Number(process.env.IMAGE_CONCURRENCY || 3);

export function frameSize(format) {
  return format === 'short' ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
}

function buildPrompt(channel, script, scene) {
  return [
    scene.visual,
    script.visualBible ? `Consistent details: ${script.visualBible}` : '',
    `Style: ${channel.artStyle || 'cinematic, highly detailed, dramatic lighting'}`,
    'No text, no letters, no watermark, no logo.'
  ].filter(Boolean).join('. ');
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }));
  return results;
}

export async function generateVisuals(channel, script, workDir, plan) {
  if (videoMode() === 'free') return generateFreeVisuals(channel, script, workDir, plan);
  const vertical = channel.format === 'short';
  const gen = vertical
    ? { width: 768, height: 1344, aspectRatio: '9:16' }
    : { width: 1344, height: 768, aspectRatio: '16:9' };
  const baseSeed = Math.floor(Math.random() * 1e6);
  const providers = {};
  const indexes = new Set(plan.scenes.map((s) => s.index));
  const todo = script.scenes.map((scene, index) => ({ scene, index })).filter((item) => indexes.has(item.index));

  await mapLimit(todo, CONCURRENCY, async ({ scene, index }) => {
    scene.prompt = buildPrompt(channel, script, scene);
    const { buffer, provider } = await generateSceneImage(scene.prompt, { ...gen, seed: baseSeed + index });
    scene.image = path.join(workDir, `scene-${String(index).padStart(3, '0')}.jpg`);
    await writeFile(scene.image, buffer);
    providers[provider] = (providers[provider] || 0) + 1;
  });

  const clips = await attachMotionClips(channel, script, plan);
  return { providers, count: todo.length, clips };
}
