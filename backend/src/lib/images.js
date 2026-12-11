// One still per scene, from xAI's image API. A blank or near-uniform frame
// is rejected and generated once more; if it is still blank the run aborts.
// Placeholder art used to ship for weeks when a provider failed quietly.
import sharp from 'sharp';
import { xaiImage, XaiError } from './xai.js';
import { MOCK } from './llm.js';

async function mockImage(prompt, { width, height, seed = 1 }) {
  const hue = (seed * 47) % 360;
  const label = prompt.slice(0, 60).replace(/[<&>]/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${hue},70%,45%)"/><stop offset="1" stop-color="hsl(${(hue + 120) % 360},70%,25%)"/>
    </linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
    <circle cx="${width * 0.3}" cy="${height * 0.35}" r="${Math.min(width, height) * 0.15}" fill="rgba(255,255,255,0.35)"/>
    <text x="50%" y="55%" font-family="DejaVu Sans, sans-serif" font-size="${Math.round(width / 26)}" fill="white" text-anchor="middle">${label}</text>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer();
}

// Rejects near-uniform frames (black/blank/safety-filtered placeholders).
async function looksBlank(buffer) {
  const { channels } = await sharp(buffer).stats();
  const avgStdev = channels.slice(0, 3).reduce((s, c) => s + c.stdev, 0) / 3;
  return avgStdev < 6;
}

export async function generateSceneImage(prompt, { width = 1024, height = 1024, seed, aspectRatio } = {}) {
  if (MOCK) return { buffer: await mockImage(prompt, { width, height, seed }), provider: 'mock' };
  const ratio = aspectRatio || (height > width ? '9:16' : '16:9');
  let buffer = await xaiImage(prompt, { aspectRatio: ratio });
  if (await looksBlank(buffer)) {
    console.warn('[images] blank frame, regenerating once');
    buffer = await xaiImage(prompt, { aspectRatio: ratio });
    if (await looksBlank(buffer)) {
      throw new XaiError(`[images] blank/uniform frame for "${prompt.slice(0, 80)}"`, { retryable: false });
    }
  }
  return { buffer, provider: 'xai' };
}
