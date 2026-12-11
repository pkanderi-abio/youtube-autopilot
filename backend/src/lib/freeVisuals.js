// VIDEO_MODE=free. No Grok images and no Grok video. TeslaTravel gets
// Pexels/Pixabay stock clips. Storytime gets free illustrations, then
// ffmpeg camera moves. A miss reuses another free hit or a local title card.
import path from 'path';
import { writeFile } from 'fs/promises';
import sharp from 'sharp';
import { completeJSON, MOCK } from './llm.js';
import { cleanQuery, searchIllustrations, searchVideos, stockKeys, takeUnused } from './stock.js';
import { probeDuration } from './ffmpeg.js';
import { withRetry } from './retry.js';

export const SHOT_MIN = 3;
export const SHOT_MAX = 6;

// Shots stay between 3 and 6 seconds. Sentence boundaries are kept when the
// sentence already falls in that range; a longer sentence is split.
export function planShots(narration, duration) {
  const total = Math.max(0.5, Number(duration) || 0.5);
  const sentences = String(narration || '').split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  if (total <= SHOT_MAX) {
    return [{ start: 0, duration: total, sentence: sentences[0] || '' }];
  }
  const weights = (sentences.length ? sentences : ['']).map((sentence) => Math.max(1, sentence.length));
  const weightSum = weights.reduce((sum, n) => sum + n, 0);
  const split = [];
  weights.forEach((weight, i) => {
    let left = total * weight / weightSum;
    const sentence = sentences[i] || '';
    while (left > SHOT_MAX + 0.05) {
      let chunk = Math.min(SHOT_MAX, 4.5);
      if (left - chunk < SHOT_MIN) chunk = left / 2;
      split.push({ duration: chunk, sentence });
      left -= chunk;
    }
    if (left > 0.05) split.push({ duration: left, sentence });
  });
  const merged = [];
  for (const piece of split) {
    const prev = merged[merged.length - 1];
    if (prev && piece.duration < SHOT_MIN && prev.duration + piece.duration <= SHOT_MAX) {
      prev.duration += piece.duration;
    } else {
      merged.push({ ...piece });
    }
  }
  if (merged.length > 1 && merged.at(-1).duration < SHOT_MIN && merged.at(-2).duration + merged.at(-1).duration <= SHOT_MAX) {
    merged.at(-2).duration += merged.pop().duration;
  }
  let cursor = 0;
  return merged.map((piece, index) => {
    const length = index === merged.length - 1 ? Math.max(0.4, total - cursor) : piece.duration;
    const shot = { start: cursor, duration: length, sentence: piece.sentence };
    cursor += length;
    return shot;
  });
}

function localQuery(scene, kids) {
  return cleanQuery(scene.visual || scene.narration || scene.caption || '', { kids });
}

export async function stockQueries(channel, script, plan) {
  const kids = Boolean(channel.madeForKids || channel.contentStyle === 'babyLearning');
  const local = plan.scenes.map((item) => ({
    index: item.index,
    query: localQuery(script.scenes[item.index], kids)
  }));
  if (MOCK) return local;
  try {
    const out = await completeJSON(`
Write one short stock-search query for each scene. 2-5 concrete nouns a stock library would tag.
${kids ? 'Audience is ages 1-4. Objects, animals, and simple places only. No people, no scary, no text.' : 'Documentary footage. No logos.'}
Scenes:
${local.map((row) => `${row.index}. ${script.scenes[row.index].visual || row.query}`).join('\n')}
Return JSON: {"scenes": [{"index": 0, "query": "..."}]}
`.trim(), {
      maxTokens: 500,
      temperature: 0.2,
      mock: () => ({ scenes: local })
    });
    const byIndex = new Map((out.scenes || []).map((row) => [Number(row.index), cleanQuery(row.query, { kids })]));
    return local.map((row) => ({ index: row.index, query: byIndex.get(row.index) || row.query }));
  } catch (error) {
    console.warn(`[stock] keyword call failed (${error.message}) - using scene words`);
    return local;
  }
}

async function titleCard(label, { width, height, seed = 1 }) {
  const hue = (seed * 47) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${hue},65%,42%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360},55%,22%)"/>
    </linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
    <circle cx="${width * (0.25 + (seed % 5) * 0.12)}" cy="${height * (0.22 + (seed % 3) * 0.18)}" r="${Math.min(width, height) * (0.12 + (seed % 4) * 0.03)}" fill="rgba(255,255,255,0.2)"/>
    <rect x="${width * 0.08}" y="${height * (0.55 + (seed % 3) * 0.05)}" width="${width * 0.35}" height="${height * 0.08}" rx="20" fill="rgba(255,255,255,0.12)"/>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer();
}

async function download(url, fetchImpl) {
  return withRetry(async () => {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) {
      const error = new Error(`HTTP ${res.status}`);
      error.retryable = res.status === 429 || res.status >= 500;
      throw error;
    }
    return Buffer.from(await res.arrayBuffer());
  }, { attempts: 3, label: 'stock download' });
}

export async function generateFreeVisuals(channel, script, workDir, plan, { fetchImpl = fetch } = {}) {
  const kids = Boolean(channel.madeForKids || channel.contentStyle === 'babyLearning');
  const vertical = channel.format === 'short';
  const size = vertical ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
  const keys = stockKeys();
  const providers = {};
  const sources = [];
  const reused = [];
  const used = new Set();
  const queries = (!keys.pexels && !keys.pixabay) || MOCK
    ? plan.scenes.map((item) => ({ index: item.index, query: localQuery(script.scenes[item.index], kids) }))
    : await stockQueries(channel, script, plan);
  if (!keys.pexels && !keys.pixabay) {
    console.warn('[stock] PEXELS_API_KEY and PIXABAY_API_KEY are unset - animated title cards only');
  }
  const queryFor = new Map(queries.map((row) => [row.index, row.query]));
  let clips = 0;
  const GENTLE_CAMERAS = ['push-in', 'pan-right', 'pan-left', 'pull-out', 'tilt-up'];
const suffixes = ['', 'close up', 'wide shot', 'detail'];

  async function findHit(query) {
    if (MOCK || (!keys.pexels && !keys.pixabay)) return null;
    const tries = [query, ...suffixes.slice(1).map((suffix) => `${query} ${suffix}`)];
    for (const attempt of tries) {
      const hits = kids
        ? await searchIllustrations(attempt, { vertical, kids, fetchImpl })
        : await searchVideos(attempt, { vertical, fetchImpl });
      const hit = takeUnused(hits, used);
      if (hit) return hit;
      if (!kids) {
        const pictures = await searchIllustrations(attempt, { vertical, kids: false, fetchImpl });
        const picture = takeUnused(pictures, used);
        if (picture) return picture;
      }
    }
    return null;
  }

  async function motionCard(sceneIndex, shotIndex) {
    const seed = sceneIndex * 17 + shotIndex * 3 + 1;
    const buffer = await titleCard('', { ...size, seed });
    const file = path.join(workDir, `card-${sceneIndex}-${shotIndex}.jpg`);
    await writeFile(file, buffer);
    providers.card = (providers.card || 0) + 1;
    sources.push({ provider: 'card', id: `${sceneIndex}-${shotIndex}`, kind: 'image' });
    return { image: file, camera: GENTLE_CAMERAS[seed % GENTLE_CAMERAS.length], pace: 0.85 };
  }

  for (const item of plan.scenes) {
    const scene = script.scenes[item.index];
    const seconds = scene.speechDuration
      ? scene.speechDuration + (item.pauseSeconds ?? 0.3)
      : (scene.duration || 4);
    const query = queryFor.get(item.index) || localQuery(scene, kids);
    const planned = planShots(scene.narration || scene.caption || '', seconds);
    const shots = [];
    for (const [shotIndex, plannedShot] of planned.entries()) {
      const shotQuery = shotIndex === 0 ? query : `${query} ${suffixes[shotIndex % suffixes.length]}`.trim();
      let visual = null;
      try {
        const hit = await findHit(shotQuery);
        if (hit) {
          const buffer = await download(hit.url, fetchImpl);
          const base = path.join(workDir, `scene-${String(item.index).padStart(3, '0')}-${shotIndex}`);
          if (hit.kind === 'video') {
            const file = `${base}.mp4`;
            await writeFile(file, buffer);
            const duration = await probeDuration(file);
            if (duration < 0.4) throw new Error('clip too short');
            visual = { clip: { path: file, duration }, camera: 'push-in', pace: 0.85 };
            clips += 1;
          } else {
            const file = `${base}.jpg`;
            await writeFile(file, buffer);
            visual = { image: file, camera: GENTLE_CAMERAS[(item.index + shotIndex) % GENTLE_CAMERAS.length], pace: 0.85 };
          }
          used.add(`${hit.provider}:${hit.id}`);
          providers[hit.provider] = (providers[hit.provider] || 0) + 1;
          sources.push({ provider: hit.provider, id: hit.id, kind: hit.kind, user: hit.user || '', pageUrl: hit.pageUrl || '', query: shotQuery });
          console.log(`[stock] scene ${item.index} shot ${shotIndex}: ${hit.provider} ${hit.kind} ${hit.id} "${shotQuery}"`);
        }
      } catch (error) {
        console.warn(`[stock] scene ${item.index} shot ${shotIndex} failed (${error.message}) - generated motion`);
      }
      if (!visual) visual = await motionCard(item.index, shotIndex);
      shots.push({
        ...visual,
        duration: plannedShot.duration,
        transition: shotIndex === 0 ? (item.transition || 'cut') : 'fade',
        transitionSeconds: shotIndex === 0 ? (item.transitionSeconds || 0) : 0.2
      });
    }
    scene.shots = shots;
    scene.image = shots.find((shot) => shot.image)?.image || shots[0].image;
    if (!scene.image && shots[0].clip) {
      scene.image = path.join(workDir, `scene-${String(item.index).padStart(3, '0')}-poster.jpg`);
      await writeFile(scene.image, await titleCard('', { ...size, seed: item.index + 5 }));
    }
  }
  return { providers, count: plan.scenes.length, clips, sources };
}
