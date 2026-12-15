// The only visuals path: no paid image or video model. TeslaTravel gets
// Pexels/Pixabay stock clips. Storytime gets free illustrations, then
// ffmpeg camera moves. A miss reuses another free hit or a local title card.
import path from 'path';
import { writeFile } from 'fs/promises';
import sharp from 'sharp';
import { completeJSON, MOCK } from './llm.js';
import { cleanQuery, commonsCategoryFor, searchForShot, STOCK_USER_AGENT } from './stock.js';
import { anchorQueries, autoAccept, CANDIDATES_PER_SHOT, chooseRelevant, cleanEntity, judgeRelevance, keywordOverlap, kidsSearchQueries, rejectionReason } from './relevance.js';
import { setUsageStage } from './gemini.js';
import { ffmpeg, probeDuration } from './ffmpeg.js';
import { mapLimit, withRetry } from './retry.js';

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

// Visual prompts open with a camera direction ("Wide shot of a narrow street").
// Searched as written, it finds anything wide. Drop that opening, and only when
// it really is one, so "High bridge over a gorge" is left alone.
const CAMERA_WORD = /^(?:a|an|the|of|extreme|ultra|very|wide|medium|mid|close|low|high|overhead|aerial|panoramic|tracking|establishing|bird's|birds|eye|top|down|level|interior|exterior|angle|up|shot|view|closeup|midshot)$/i;
const CAMERA_NOUN = /^(?:angle|up|shot|view|closeup|midshot)$/i;
export function stripCamera(text) {
  const clean = String(text || '').trim();
  const words = clean.replace(/[\u2010-\u2015]/g, '-').split(/\s+/);
  let n = 0;
  let noun = false;
  for (; n < words.length; n++) {
    const parts = words[n].replace(/[^a-zA-Z'-]/g, '').split('-');
    if (!parts.every((part) => CAMERA_WORD.test(part))) break;
    noun = noun || parts.some((part) => CAMERA_NOUN.test(part));
  }
  return noun && n < words.length ? words.slice(n).join(' ') : clean;
}

// The place or thing the narration keeps naming, e.g. "Baarle".
export function mainSubject(script) {
  const counts = new Map();
  for (const scene of script?.scenes || []) {
    for (const [word] of String(scene.narration || '').matchAll(/(?<=[a-z,] )[A-Z][a-z]{3,}/g)) {
      counts.set(word, (counts.get(word) || 0) + 1);
    }
  }
  const [top] = [...counts].sort((a, b) => b[1] - a[1]);
  return top && top[1] >= 2 ? top[0] : '';
}

const FILLER = new Set(['the', 'and', 'with', 'where', 'from', 'into', 'that', 'this', 'its', 'for', 'same', 'while', 'near', 'two', 'left', 'right', 'through', 'across']);

export function entityFromScene(scene) {
  const raw = `${stripCamera(scene?.visual)}. ${scene?.narration || ''}`;
  const hyphenated = raw.match(/\b[A-Z][a-z]+(?:-[A-Z][a-z]+)+\b/);
  const multi = raw.match(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,3}\b/);
  const found = [hyphenated?.[0], multi?.[0]].filter(Boolean).sort((a, b) => b.length - a.length);
  return cleanEntity(found[0] || '');
}

export function fallbackQueries(scene, kids, entity = '') {
  if (kids) {
    const text = `${scene?.visual || ''} ${scene?.narration || ''} ${scene?.caption || ''}`;
    return kidsSearchQueries('', [text]);
  }
  const words = stripCamera(scene?.visual || scene?.narration || scene?.caption || '')
    .replace(/[^a-zA-Z0-9 ]/g, ' ').split(/\s+/)
    .filter((word) => word.length > 2 && !FILLER.has(word.toLowerCase()))
    .slice(0, 5);
  const primary = words.join(' ') || 'landscape';
  const extra = [entity, ...words.slice(0, 2)].filter(Boolean).join(' ');
  const broad = entity || words.slice(0, 2).join(' ');
  return [...new Set([primary, extra, broad].filter(Boolean))].slice(0, 3);
}

export function kidsEntityFromText(text) {
  const queries = kidsSearchQueries('', [text]);
  return queries.find((query) => !/\bclipart\b/i.test(query)) || queries[0] || 'animal';
}

// A later shot may reuse a picture already accepted for this video when it
// shows the same object. A shoe buckle does not stand in for a hen.
export function reusableIllustration(entity, accepted, kids = false) {
  for (const item of accepted || []) {
    if (!item?.image && !item?.clip) continue;
    if (rejectionReason(item, { kids, entity, query: item.query || '' })) continue;
    if (!keywordOverlap(entity, item, { kids }).ok) continue;
    return item;
  }
  return null;
}

// Search terms built from the scene's own words, used when the model gives none.
function sceneTerms(scene, kids, subject) {
  const text = `${scene.visual || ''} ${scene.narration || ''} ${scene.caption || ''}`;
  if (kids) return { entity: kidsEntityFromText(text), queries: fallbackQueries(scene, kids) };
  const named = entityFromScene(scene) || (subject && text.includes(subject) ? subject : '');
  const queries = fallbackQueries(scene, kids, named);
  return { entity: named || queries[0].split(' ').slice(0, 3).join(' '), queries };
}

// One broken bracket used to throw away every scene's terms. Each row is a
// flat object, so the intact ones can be read out of a malformed reply.
export function salvageKeywordRows(raw) {
  return (String(raw || '').match(/\{[^{}]*\}/g) || []).flatMap((block) => {
    try {
      const row = JSON.parse(block);
      return row.entity && Array.isArray(row.queries) ? [row] : [];
    } catch {
      return [];
    }
  });
}

function keywordPrompt(rows, script, kids) {
  return `
${kids ? `For each scene name the one object a toddler would point at, in one or two ordinary words.
Use the rhyme's own word. Do not swap it for a rare synonym, and do not avoid a short everyday word.
Do not add style words such as cartoon, pastel, shiny, cute, or friendly, and do not name the camera.
queries[0] is that object, with a color only when the picture depends on the color.
queries[1] is the object alone.
queries[2] is the object plus the word clipart.
No people, no scary subjects, no text in the picture.` : `For each scene name the subject the picture must show, then write search queries.
The entity is a place, vehicle, machine, or part, such as "Baarle-Nassau", "Falkirk Wheel", "aircraft carrier", or "tailhook". Never a vague word like door, building, street, view, or scene.
The first two queries must include that entity. The third is a shorter fallback that still names the entity.
Never use camera words such as wide shot, close-up, angle, or view.
Documentary photograph or clip. No logos, no book pages, no diagrams unless the scene is about a map.`}
Scenes:
${rows.map((row) => {
    const scene = script.scenes[row.index];
    return `${row.index}. ${scene.narration || ''} | ${scene.visual || row.queries[0]}`;
  }).join('\n')}
Return ONE JSON object with every scene in the same array: {"scenes": [{"index": 0, "entity": "...", "queries": ["...", "...", "..."]}]}
`.trim();
}

export const KEYWORD_BATCH = 18;

// Ask in batches (a 54-scene reply does not fit one answer), then ask once
// more for whatever is still missing.
async function askKeywords(local, script, kids, complete) {
  const found = new Map();
  for (let round = 0; round < 2; round++) {
    const missing = local.filter((row) => !found.has(row.index));
    for (let i = 0; i < missing.length; i += KEYWORD_BATCH) {
      const rows = missing.slice(i, i + KEYWORD_BATCH);
      const asked = new Set(rows.map((row) => row.index));
      let answers = [];
      try {
        const out = await complete(keywordPrompt(rows, script, kids), {
          maxTokens: 1600,
          mock: () => ({ scenes: rows })
        });
        answers = Array.isArray(out?.scenes) ? out.scenes : [];
      } catch (error) {
        answers = salvageKeywordRows(error.raw);
        console.warn(`[stock] keyword reply unusable (${error.message}) - kept ${answers.length} of ${rows.length} scenes`);
        if (error.credit) return found;
      }
      for (const row of answers) {
        const index = Number(row?.index);
        if (asked.has(index) && cleanEntity(row.entity) && Array.isArray(row.queries)) found.set(index, row);
      }
    }
    if (found.size === local.length) break;
  }
  return found;
}

export async function stockQueries(channel, script, plan, { complete = completeJSON, mock = MOCK } = {}) {
  const kids = Boolean(channel.madeForKids || channel.contentStyle === 'babyLearning');
  const subject = kids ? '' : mainSubject(script);
  const local = plan.scenes.map((item) => ({ index: item.index, ...sceneTerms(script.scenes[item.index], kids, subject) }));
  if (mock) return local;
  setUsageStage('keywords');
  const found = await askKeywords(local, script, kids, complete);
  const missed = local.filter((row) => !found.has(row.index)).length;
  if (missed) console.warn(`[stock] no search terms from the model for ${missed} of ${local.length} scenes - using scene words`);
  return local.map((row) => {
    const source = found.get(row.index) || {};
    const rawEntity = cleanEntity(source.entity) || row.entity;
    const queries = anchorQueries(rawEntity, (source.queries || row.queries).map((query) => cleanQuery(query, { kids })), kids);
    const entity = kids
      ? (queries.find((query) => !/\bclipart\b/i.test(query)) || rawEntity)
      : rawEntity;
    return { index: row.index, entity, queries };
  });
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
    ? plan.scenes.map((item) => {
      const scene = script.scenes[item.index];
      const list = fallbackQueries(scene, kids);
      return { index: item.index, entity: entityFromScene(scene) || list[0], queries: list };
    })
    : await stockQueries(channel, script, plan);
  const queryFor = new Map(queries.map((row) => {
    const entity = row.entity || row.queries?.[0] || '';
    return [row.index, { entity, queries: anchorQueries(entity, row.queries || [], kids) }];
  }));
  let clips = 0;
  const accepted = [];
  const GENTLE_CAMERAS = ['push-in', 'pan-right', 'pan-left', 'pull-out', 'tilt-up'];
  const suffixes = ['close up', 'wide shot', 'detail'];
  const categoryCache = new Map();

  async function categoryFor(entity) {
    if (kids || !entity || MOCK) return '';
    if (categoryCache.has(entity)) return categoryCache.get(entity);
    const category = await commonsCategoryFor(entity, fetchImpl);
    categoryCache.set(entity, category);
    if (category) console.log(`[stock] commons category for "${entity}": Category:${category}`);
    return category;
  }

  async function motionCard(sceneIndex, shotIndex) {
    const seed = sceneIndex * 17 + shotIndex * 3 + 1;
    const buffer = await titleCard('', { ...size, seed });
    const file = path.join(workDir, `card-${sceneIndex}-${shotIndex}.jpg`);
    await writeFile(file, buffer);
    providers.card = (providers.card || 0) + 1;
    sources.push({ provider: 'card', id: `${sceneIndex}-${shotIndex}`, kind: 'image', license: '' });
    return { image: file, camera: GENTLE_CAMERAS[seed % GENTLE_CAMERAS.length], pace: 0.85, real: false, relevant: false, score: 0, reason: 'no relevant image' };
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
    return {
      image: file, camera: GENTLE_CAMERAS[seed % GENTLE_CAMERAS.length], pace: 0.85,
      real: true, relevant: true, score: 1, reason: 'fixture', source
    };
  }

  async function downloadHit(item, shotIndex, hit) {
    const buffer = await download(hit.url, fetchImpl);
    const base = path.join(workDir, `scene-${String(item.index).padStart(3, '0')}-${shotIndex}`);
    if (hit.kind === 'video') {
      const raw = `${base}-src.mp4`;
      const file = `${base}.mp4`;
      await writeFile(raw, buffer);
      await ffmpeg(['-i', raw, '-t', '6', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', file]);
      const duration = await probeDuration(file);
      if (duration < 0.4) throw new Error('clip too short');
      return { visual: { clip: { path: file, duration: Math.min(duration, SHOT_MAX) }, camera: 'push-in', pace: 0.85 }, isClip: true };
    }
    const file = `${base}.jpg`;
    await writeFile(file, buffer);
    return { visual: { image: file, camera: GENTLE_CAMERAS[(item.index + shotIndex) % GENTLE_CAMERAS.length], pace: 0.85 }, isClip: false };
  }

  function recordHit(item, shotIndex, hit, { visual, isClip }) {
    if (isClip) clips += 1;
    used.add(`${hit.provider}:${hit.id}`);
    providers[hit.provider] = (providers[hit.provider] || 0) + 1;
    sources.push({
      provider: hit.provider, id: hit.id, kind: hit.kind, user: hit.user || '',
      pageUrl: hit.pageUrl || '', query: hit.query, license: hit.license || ''
    });
    console.log(`[stock] scene ${item.index} shot ${shotIndex}: ${hit.provider} ${hit.kind} ${hit.id} "${hit.query}" score ${Number(hit.score).toFixed(2)} (${hit.reason})`);
    return { ...visual, real: true, relevant: true, score: hit.score, reason: hit.reason };
  }

  // Scenes about one place ask the same searches. Each shot sets its best hit
  // aside so the next one looks further down the results, not at the same clip.
  const reserved = new Set(used);
  const blocks = [];
  for (const item of plan.scenes) {
    const scene = script.scenes[item.index];
    const seconds = scene.speechDuration
      ? scene.speechDuration + (item.pauseSeconds ?? 0.3)
      : (scene.duration || 4);
    const meta = queryFor.get(item.index) || { entity: entityFromScene(scene), queries: fallbackQueries(scene, kids) };
    const planned = planShots(scene.narration || scene.caption || '', seconds);
    const category = process.env.STOCK_FIXTURE === '1' ? '' : await categoryFor(meta.entity);
    const groups = [];
    for (const [shotIndex, plannedShot] of planned.entries()) {
      const shotQueries = shotIndex === 0
        ? meta.queries
        : [...meta.queries, `${meta.entity} ${suffixes[shotIndex % suffixes.length]}`.trim()];
      groups.push({ shot: shotIndex, duration: plannedShot.duration, queries: shotQueries, candidates: [] });
    }
    if (process.env.STOCK_FIXTURE !== '1' && !MOCK) {
      for (const group of groups) {
        group.candidates = (await searchForShot({
          queries: group.queries,
          entity: meta.entity,
          category,
          kids,
          vertical,
          fetchImpl,
          used: reserved,
          limit: CANDIDATES_PER_SHOT
        })).slice(0, CANDIDATES_PER_SHOT);
        const [best] = group.candidates;
        if (best) reserved.add(`${best.provider}:${best.id}`);
      }
    }
    blocks.push({ item, scene, meta, groups });
  }
  const pending = [];
  const pendingByKey = new Map();
  let auto = 0;
  for (const block of blocks) {
    for (const group of block.groups) {
      group.candidates.forEach((candidate, index) => {
        if (autoAccept(block.meta.entity, candidate)) {
          auto += 1;
          return;
        }
        const id = pending.length;
        pendingByKey.set(`${block.item.index}:${group.shot}:${index}`, id);
        pending.push({
          id,
          entity: block.meta.entity,
          candidate,
          scene: block.item.index,
          shot: group.shot,
          index
        });
      });
    }
  }
  if (pending.length) {
    console.log(`[stock] relevance auto-accepted ${auto}, checking ${pending.length}`);
  } else if (auto) {
    console.log(`[stock] relevance auto-accepted ${auto}, no model call`);
  }
  const answers = await judgeRelevance(pending);
  const taken = new Set(used);
  const yesById = new Map(answers.map((answer) => [Number(answer.id), answer.yes === true]));
  for (const block of blocks) {
    if (process.env.STOCK_FIXTURE !== '1' && !MOCK) {
      const verdicts = [];
      for (const group of block.groups) {
        group.candidates.forEach((candidate, index) => {
          const rowId = pendingByKey.get(`${block.item.index}:${group.shot}:${index}`);
          if (rowId == null || !yesById.has(rowId)) return;
          verdicts.push({ shot: group.shot, index, yes: yesById.get(rowId), reason: '' });
        });
      }
      const picked = chooseRelevant(block.meta.entity, block.groups, verdicts, taken, { kids });
      for (const group of block.groups) {
        group.hit = picked.get(group.shot) || null;
        if (group.hit) taken.add(`${group.hit.provider}:${group.hit.id}`);
      }
    }
  }
  if (process.env.STOCK_FIXTURE !== '1') {
    const toDownload = blocks.flatMap((block) =>
      block.groups.filter((group) => group.hit).map((group) => ({ item: block.item, group }))
    );
    await mapLimit(toDownload, 3, async ({ item, group }) => {
      try {
        group.downloaded = await downloadHit(item, group.shot, group.hit);
      } catch (error) {
        group.downloadError = error;
      }
    });
  }
  for (const block of blocks) {
    const { item, scene, meta, groups } = block;
    const shots = [];
    for (const group of groups) {
      let visual = null;
      if (process.env.STOCK_FIXTURE === '1') {
        visual = await fixtureStill(item.index, group.shot, group.queries[0]);
      } else if (group.hit) {
        if (group.downloaded) {
          visual = recordHit(item, group.shot, group.hit, group.downloaded);
          accepted.push({
            ...group.hit,
            image: visual.image,
            clip: visual.clip,
            camera: visual.camera,
            pace: visual.pace,
            score: visual.score
          });
        } else if (group.downloadError) {
          console.warn(`[stock] scene ${item.index} shot ${group.shot} failed (${group.downloadError.message}) - generated motion`);
        }
      }
      if (!visual) {
        const prior = reusableIllustration(meta.entity, accepted, kids);
        if (prior) {
          providers[prior.provider] = (providers[prior.provider] || 0) + 1;
          sources.push({
            provider: prior.provider, id: prior.id, kind: prior.kind || 'image', user: prior.user || '',
            pageUrl: prior.pageUrl || '', query: prior.query || '', license: prior.license || ''
          });
          visual = {
            image: prior.image,
            clip: prior.clip,
            camera: prior.camera || GENTLE_CAMERAS[(item.index + group.shot) % GENTLE_CAMERAS.length],
            pace: prior.pace || 0.85,
            real: true,
            relevant: true,
            score: prior.score || 1,
            reason: 'reused on-topic illustration'
          };
          console.log(`[stock] scene ${item.index} shot ${group.shot}: reused ${prior.provider} ${prior.id} for "${meta.entity}"`);
        }
      }
      if (!visual) visual = await motionCard(item.index, group.shot);
      sceneLog.push({
        scene: item.index,
        shot: group.shot,
        provider: visual.relevant ? (sources.at(-1)?.provider || 'real') : 'card',
        query: group.queries[0] || '',
        score: visual.score,
        reason: visual.reason,
        real: Boolean(visual.relevant)
      });
      console.log(JSON.stringify({
        event: 'imagery',
        scene: item.index,
        shot: group.shot,
        provider: sceneLog.at(-1).provider,
        query: sceneLog.at(-1).query,
        score: visual.score,
        reason: visual.reason,
        real: sceneLog.at(-1).real
      }));
      shots.push({
        ...visual,
        duration: group.duration,
        transition: group.shot === 0 ? (item.transition || 'cut') : 'fade',
        transitionSeconds: group.shot === 0 ? (item.transitionSeconds || 0) : 0.2
      });
    }
    scene.shots = shots;
    scene.relevant = shots.some((shot) => shot.relevant);
    scene.imagery = scene.relevant ? 'real' : 'card';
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
