// VIDEO_MODE=free. No Grok images and no Grok video. TeslaTravel gets
// Pexels/Pixabay stock clips. Storytime gets free illustrations, then
// ffmpeg camera moves. A miss reuses another free hit or a local title card.
import path from 'path';
import { writeFile } from 'fs/promises';
import sharp from 'sharp';
import { completeJSON, MOCK } from './llm.js';
import { broadenQuery, cleanQuery, searchFree, STOCK_USER_AGENT, takeUnused } from './stock.js';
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

export function fallbackQueries(scene, kids) {
  const primary = localQuery(scene, kids);
  const words = primary.split(/\s+/).filter((word) => word !== 'cartoon');
  const extra = words.slice(0, 2).join(' ');
  const broad = words[0] || (kids ? 'animal' : 'landscape');
  return [...new Set([primary, extra, broad].filter(Boolean))].slice(0, 3);
}

export async function stockQueries(channel, script, plan) {
  const kids = Boolean(channel.madeForKids || channel.contentStyle === 'babyLearning');
  const local = plan.scenes.map((item) => ({
    index: item.index,
    queries: fallbackQueries(script.scenes[item.index], kids)
  }));
  if (MOCK) return local;
  try {
    const out = await completeJSON(`
For each scene write 2 or 3 search terms that will find a real photograph or illustration.
Use concrete nouns a stock library already has, such as "Falkirk Wheel", "canal boat", "gears".
${kids ? 'Ages 1-4. Cartoon objects and animals only. No people, no scary subjects, no text in the picture.' : 'Documentary. No logos and no captions.'}
Scenes:
${local.map((row) => `${row.index}. ${script.scenes[row.index].visual || row.queries[0]}`).join('\n')}
Return JSON: {"scenes": [{"index": 0, "queries": ["...", "..."]}]}
`.trim(), {
      maxTokens: 700,
      temperature: 0.2,
      mock: () => ({ scenes: local })
    });
    const byIndex = new Map((out.scenes || []).map((row) => [Number(row.index), row.queries]));
    return local.map((row) => {
      const queries = (byIndex.get(row.index) || row.queries)
        .map((query) => cleanQuery(query, { kids }))
        .filter(Boolean)
        .slice(0, 3);
      return { index: row.index, queries: queries.length ? queries : row.queries };
    });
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
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': STOCK_USER_AGENT },
      signal: AbortSignal.timeout(60_000)
    });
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
  const providers = {};
  const sources = [];
  const sceneLog = [];
  const used = new Set();
  const queries = (MOCK && process.env.STOCK_FIXTURE !== '1')
    ? plan.scenes.map((item) => ({ index: item.index, queries: fallbackQueries(script.scenes[item.index], kids) }))
    : await stockQueries(channel, script, plan);
  const queryFor = new Map(queries.map((row) => [row.index, row.queries]));
  let clips = 0;
  const GENTLE_CAMERAS = ['push-in', 'pan-right', 'pan-left', 'pull-out', 'tilt-up'];
  const suffixes = ['close up', 'wide shot', 'detail'];

  async function findHit(queriesForShot) {
    if (process.env.STOCK_FIXTURE === '1') return null;
    if (MOCK) return null;
    const tries = [];
    for (const query of queriesForShot) tries.push(...broadenQuery(query));
    for (const attempt of [...new Set(tries)]) {
      const hits = await searchFree(attempt, { vertical, kids, fetchImpl });
      const hit = takeUnused(hits, used);
      if (hit) return { ...hit, query: attempt };
    }
    return null;
  }

  async function motionCard(sceneIndex, shotIndex) {
    const seed = sceneIndex * 17 + shotIndex * 3 + 1;
    const buffer = await titleCard('', { ...size, seed });
    const file = path.join(workDir, `card-${sceneIndex}-${shotIndex}.jpg`);
    await writeFile(file, buffer);
    providers.card = (providers.card || 0) + 1;
    sources.push({ provider: 'card', id: `${sceneIndex}-${shotIndex}`, kind: 'image', license: '' });
    return { image: file, camera: GENTLE_CAMERAS[seed % GENTLE_CAMERAS.length], pace: 0.85, real: false };
  }

  async function fixtureStill(sceneIndex, shotIndex, query) {
    const seed = sceneIndex * 19 + shotIndex * 5 + 4;
    const file = path.join(workDir, `fixture-${sceneIndex}-${shotIndex}.jpg`);
    await writeFile(file, await titleCard('', { ...size, seed }));
    providers.fixture = (providers.fixture || 0) + 1;
    const source = {
      provider: 'fixture', kind: 'image', id: `fixture-${sceneIndex}-${shotIndex}`,
      license: 'CC0', query, user: '', pageUrl: ''
    };
    sources.push(source);
    return { image: file, camera: GENTLE_CAMERAS[seed % GENTLE_CAMERAS.length], pace: 0.85, real: true, source };
  }

  for (const item of plan.scenes) {
    const scene = script.scenes[item.index];
    const seconds = scene.speechDuration
      ? scene.speechDuration + (item.pauseSeconds ?? 0.3)
      : (scene.duration || 4);
    const queriesForScene = queryFor.get(item.index) || fallbackQueries(scene, kids);
    const planned = planShots(scene.narration || scene.caption || '', seconds);
    const shots = [];
    for (const [shotIndex, plannedShot] of planned.entries()) {
      const shotQueries = shotIndex === 0
        ? queriesForScene
        : [...queriesForScene, `${queriesForScene[0]} ${suffixes[shotIndex % suffixes.length]}`];
      let visual = null;
      if (process.env.STOCK_FIXTURE === '1') {
        visual = await fixtureStill(item.index, shotIndex, shotQueries[0]);
      } else {
        try {
          const hit = await findHit(shotQueries);
          if (hit) {
            const buffer = await download(hit.url, fetchImpl);
            const base = path.join(workDir, `scene-${String(item.index).padStart(3, '0')}-${shotIndex}`);
            if (hit.kind === 'video') {
              const file = `${base}.mp4`;
              await writeFile(file, buffer);
              const duration = await probeDuration(file);
              if (duration < 0.4) throw new Error('clip too short');
              visual = { clip: { path: file, duration }, camera: 'push-in', pace: 0.85, real: true };
              clips += 1;
            } else {
              const file = `${base}.jpg`;
              await writeFile(file, buffer);
              visual = { image: file, camera: GENTLE_CAMERAS[(item.index + shotIndex) % GENTLE_CAMERAS.length], pace: 0.85, real: true };
            }
            used.add(`${hit.provider}:${hit.id}`);
            providers[hit.provider] = (providers[hit.provider] || 0) + 1;
            sources.push({
              provider: hit.provider, id: hit.id, kind: hit.kind, user: hit.user || '',
              pageUrl: hit.pageUrl || '', query: hit.query, license: hit.license || ''
            });
            console.log(`[stock] scene ${item.index} shot ${shotIndex}: ${hit.provider} ${hit.kind} ${hit.id} "${hit.query}"`);
          }
        } catch (error) {
          console.warn(`[stock] scene ${item.index} shot ${shotIndex} failed (${error.message}) - generated motion`);
        }
      }
      if (!visual) visual = await motionCard(item.index, shotIndex);
      sceneLog.push({
        scene: item.index,
        shot: shotIndex,
        provider: visual.real ? (sources.at(-1)?.provider || 'real') : 'card',
        query: shotQueries[0] || '',
        real: Boolean(visual.real)
      });
      console.log(JSON.stringify({
        event: 'imagery',
        scene: item.index,
        shot: shotIndex,
        provider: sceneLog.at(-1).provider,
        query: sceneLog.at(-1).query,
        real: sceneLog.at(-1).real
      }));
      shots.push({
        ...visual,
        duration: plannedShot.duration,
        transition: shotIndex === 0 ? (item.transition || 'cut') : 'fade',
        transitionSeconds: shotIndex === 0 ? (item.transitionSeconds || 0) : 0.2
      });
    }
    scene.shots = shots;
    scene.imagery = shots.some((shot) => shot.real) ? 'real' : 'card';
    scene.image = shots.find((shot) => shot.image)?.image || shots[0].image;
    if (!scene.image && shots[0].clip) {
      scene.image = path.join(workDir, `scene-${String(item.index).padStart(3, '0')}-poster.jpg`);
      await writeFile(scene.image, await titleCard('', { ...size, seed: item.index + 5 }));
    }
  }
  const cardScenes = plan.scenes.filter((item) => script.scenes[item.index].imagery !== 'real').length;
  if (cardScenes > 2) {
    console.warn(`[stock] WARNING: ${cardScenes} scenes used a generated card. Cards are a last resort; the job summary lists the source of every scene.`);
  }
  return { providers, count: plan.scenes.length, clips, sources, sceneLog };
}
